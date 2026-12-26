import UIKit
import WebKit
import UniformTypeIdentifiers
import Vision
import PhotosUI
import AVFoundation
import AuthenticationServices

/**
 * The page's web view, with Phevere in the text-selection menu, as Android lists Phevere on
 * its selection bar. iOS 16+ builds the edit menu through buildMenu(with:); older systems
 * read UIMenuController's custom items.
 */
final class PhevereWebView: WKWebView {
  var onLookup: (() -> Void)?

  override func buildMenu(with builder: UIMenuBuilder) {
    super.buildMenu(with: builder)
    if #available(iOS 16.0, *), builder.system == .context {
      let item = UICommand(title: "Phevere", action: #selector(phevereLookup(_:)))
      builder.insertChild(UIMenu(title: "", options: .displayInline, children: [item]), atStartOfMenu: .root)
    }
  }

  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == #selector(phevereLookup(_:)) { return true }
    return super.canPerformAction(action, withSender: sender)
  }

  @objc func phevereLookup(_ sender: Any?) {
    onLookup?()
  }

  static func installLegacyMenuItem() {
    if #available(iOS 16.0, *) { return }
    UIMenuController.shared.menuItems = [UIMenuItem(title: "Phevere", action: #selector(phevereLookup(_:)))]
  }
}

/**
 * Versioned store for phevere.sqlite shared by the full app and the stripMode pop-up WebViews.
 * Matches Android's Notebook.java optimistic-concurrency protocol used by sqljs-vocab-db.ts so
 * saves from the pop-up and main WebView never silently clobber each other.
 */
private final class WeakNotebookPage {
  let id: ObjectIdentifier
  weak var vc: PhevereViewController?
  init(_ vc: PhevereViewController) {
    self.id = ObjectIdentifier(vc)
    self.vc = vc
  }
}

private enum NotebookStore {
  private static let fileName = "phevere.sqlite"
  private static let queue = DispatchQueue(label: "com.phevere.notebook", qos: .userInitiated)
  private static let pagesLock = NSLock()
  private static var pages: [WeakNotebookPage] = []
  private static var version: Int64 = 1

  private static var fileURL: URL {
    FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
      .appendingPathComponent(fileName)
  }

  static func register(_ page: PhevereViewController) {
    let id = ObjectIdentifier(page)
    pagesLock.lock()
    pages.removeAll { $0.vc == nil || $0.id == id }
    pages.append(WeakNotebookPage(page))
    pagesLock.unlock()
  }

  static func unregister(id: ObjectIdentifier) {
    pagesLock.lock()
    pages.removeAll { $0.vc == nil || $0.id == id }
    pagesLock.unlock()
  }

  static func currentVersion(_ done: @escaping (Int64) -> Void) {
    queue.async {
      done(version)
    }
  }

  static func ensureOfflineMigrated(_ done: @escaping () -> Void) {
    queue.async {
      OfflineDb.shared.migrateFromNotebookIfNeeded(notebookUrl: fileURL)
      done()
    }
  }

  static func read(_ done: @escaping (Result<[String: Any], Error>) -> Void) {
    queue.async {
      let url = fileURL
      let v = version
      if !FileManager.default.fileExists(atPath: url.path) {
        done(.success(["b64": NSNull(), "version": v]))
        return
      }
      OfflineDb.shared.migrateFromNotebookIfNeeded(notebookUrl: url)
      do {
        let data = try Data(contentsOf: url)
        done(.success(["b64": data.base64EncodedString(), "version": v]))
      } catch {
        done(.failure(error))
      }
    }
  }

  static func write(
    b64: String,
    base: Int64,
    from sender: PhevereViewController,
    done: @escaping (Result<[String: Any], Error>) -> Void
  ) {
    queue.async {
      if base != version {
        done(.success(["conflict": true, "version": version]))
        return
      }
      guard let data = Data(base64Encoded: b64, options: .ignoreUnknownCharacters) else {
        done(.failure(NSError(domain: "phevere", code: 400, userInfo: [NSLocalizedDescriptionKey: "Invalid notebook data"])))
        return
      }
      do {
        try data.write(to: fileURL, options: .atomic)
        version += 1
        let next = version
        pagesLock.lock()
        pages.removeAll { $0.vc == nil }
        let others = pages.compactMap { $0.vc }.filter { $0 !== sender }
        pagesLock.unlock()
        DispatchQueue.main.async {
          for page in others {
            page.notifyNotebookChanged(next)
          }
        }
        done(.success(["ok": true, "version": next]))
      } catch {
        done(.failure(error))
      }
    }
  }
}

final class PhevereViewController: UIViewController, WKScriptMessageHandler, WKURLSchemeHandler, WKNavigationDelegate, WKUIDelegate, UIDocumentPickerDelegate, PHPickerViewControllerDelegate, UIImagePickerControllerDelegate, UINavigationControllerDelegate, AVSpeechSynthesizerDelegate, ASWebAuthenticationPresentationContextProviding {
  var stripMode = false
  private var web: PhevereWebView!
  private var pendingJsId: String?
  private var pendingSaveText: String = ""
  private var pendingOcrId: String?
  private var exportingFile = false
  private let synth = AVSpeechSynthesizer()
  private var player: AVPlayer?
  private var playerEnd: NSObjectProtocol?
  private var playerFail: NSObjectProtocol?
  private var playerStatusObs: NSKeyValueObservation?
  private var playerTimeout: DispatchWorkItem?
  private var pendingSpeakId: String?
  private var pendingClose: (() -> Void)?
  private var pendingCloseWork: DispatchWorkItem?
  /// Bumped by every speak and stop, so a Neural render that finishes late is dropped.
  private var speakToken = 0
  private var authSession: ASWebAuthenticationSession?
  /** A swipe in from the left edge goes back one step in the page, as in a navigation stack. */
  private var edgeBack: UIScreenEdgePanGestureRecognizer?
  private var pageReady = false

  deinit {
    NotebookStore.unregister(id: ObjectIdentifier(self))
    pendingCloseWork?.cancel()
    stopPlayback()
    NotificationCenter.default.removeObserver(self)
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = UIColor(red: 0.957, green: 0.941, blue: 0.918, alpha: 1)
    let conf = WKWebViewConfiguration()
    conf.setURLSchemeHandler(self, forURLScheme: "app")
    let shim = WKUserScript(
      source: """
      window.PhevereBridge = {
        call: function(method, id, params) {
          window.webkit.messageHandlers.PhevereBridge.postMessage({method: method, id: id, params: params});
        }
      };
      """,
      injectionTime: .atDocumentStart,
      forMainFrameOnly: true
    )
    conf.userContentController.addUserScript(shim)
    conf.userContentController.add(self, name: "PhevereBridge")
    conf.allowsInlineMediaPlayback = true
    if #available(iOS 10.0, *) {
      conf.mediaTypesRequiringUserActionForPlayback = []
    }
    web = PhevereWebView(frame: view.bounds, configuration: conf)
    web.onLookup = { [weak self] in self?.lookUpSelection() }
    PhevereWebView.installLegacyMenuItem()
    web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    web.navigationDelegate = self
    web.uiDelegate = self
    web.scrollView.contentInsetAdjustmentBehavior = .never
    view.addSubview(web)
    NotebookStore.register(self)
    if !stripMode {
      let pan = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(edgeSwipe(_:)))
      pan.edges = .left
      // Off until the page says it has a step to go back to (setBackEnabled).
      pan.isEnabled = false
      web.addGestureRecognizer(pan)
      // A touch that starts at the edge belongs to Back, not to the page's scroller; anywhere
      // else the edge pan fails at once and scrolling starts as usual.
      web.scrollView.panGestureRecognizer.require(toFail: pan)
      edgeBack = pan
      NotificationCenter.default.addObserver(self, selector: #selector(onNotifyRoute), name: .phevereRoute, object: nil)
    }
    let page = stripMode ? "app://localhost/index.html?mode=strip" : "app://localhost/index.html"
    web.load(URLRequest(url: URL(string: page)!))
    synth.delegate = self
  }

  func injectPending() {
    guard let text = IncomingStore.text else { return }
    let origin = IncomingStore.origin ?? "share"
    IncomingStore.text = nil
    let js = "window.__pvIncoming && window.__pvIncoming(\(Self.jsonString(text)), \(Self.jsonString(origin)))"
    web?.evaluateJavaScript(js, completionHandler: nil)
  }

  @objc private func onNotifyRoute() {
    guard !stripMode, pageReady else { return }
    injectNotificationRoute()
  }

  func injectNotificationRoute() {
    guard !stripMode, pageReady, let web = web,
          let raw = IncomingStore.pendingRoute, !raw.isEmpty else { return }
    IncomingStore.pendingRoute = nil
    guard let normalized = Self.extractRouteJson(raw) else { return }
    let js = "window.__pvNotifyRoute && window.__pvNotifyRoute(JSON.parse(\(Self.jsonString(normalized))))"
    DispatchQueue.main.async {
      web.evaluateJavaScript(js, completionHandler: nil)
    }
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    if stripMode { injectPending() }
    pushInsets()
  }

  /**
   * The edit menu's Phevere item. The page decides, as on Android: the pop-up and Scan look up
   * in place; anywhere else the pop-up opens beside the selection.
   */
  private func lookUpSelection() {
    let js = "window.__pvSelectionAction ? window.__pvSelectionAction() : null"
    web.evaluateJavaScript(js) { [weak self] value, _ in
      guard let self = self, let out = value as? [String: Any], let text = out["text"] as? String,
            out["inPlace"] as? Bool != true else { return }
      self.openPopup(text, rect: Self.rect(out["rect"] as? [String: Any]))
    }
  }

  /**
   * The left-edge swipe: once the finger has come a third of the way across, or flicks
   * across, the page goes back one step, as Android's Back does.
   */
  @objc private func edgeSwipe(_ pan: UIScreenEdgePanGestureRecognizer) {
    guard pan.state == .ended else { return }
    let moved = pan.translation(in: view).x
    let speed = pan.velocity(in: view).x
    guard moved > view.bounds.width / 3 || (moved > 40 && speed > 500) else { return }
    web.evaluateJavaScript("window.__pvBack ? window.__pvBack() : false", completionHandler: nil)
  }

  /** Page rectangle in CSS px, which WKWebView lays out 1:1 in points. */
  private static func rect(_ box: [String: Any]?) -> CGRect? {
    guard let box = box, let l = box["left"] as? Double, let t = box["top"] as? Double,
          let r = box["right"] as? Double, let b = box["bottom"] as? Double else { return nil }
    return CGRect(x: l, y: t, width: max(1, r - l), height: max(1, b - t))
  }

  private func openPopup(_ text: String, rect: CGRect?) {
    IncomingStore.text = text
    IncomingStore.origin = "selection"
    (parent as? RootHostController)?.presentStrip(anchor: rect, in: web)
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    pushInsets()
  }

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let body = message.body as? [String: Any],
          let method = body["method"] as? String,
          let id = body["id"] as? String else { return }
    let paramsStr = body["params"] as? String ?? "{}"
    let params = (try? JSONSerialization.jsonObject(with: Data(paramsStr.utf8))) as? [String: Any] ?? [:]
    handle(method: method, id: id, params: params)
  }

  private func handle(method: String, id: String, params: [String: Any]) {
    switch method {
    case "http":
      Self.http(params) { result in
        switch result {
        case .success(let obj): self.resolve(id, obj)
        case .failure(let err): self.fail(id, err.localizedDescription)
        }
      }
    case "readFile":
      let name = params["name"] as? String ?? "file"
      if let data = Self.readFile(name) {
        resolve(id, ["b64": data.base64EncodedString()])
      } else {
        resolve(id, ["b64": NSNull()])
      }
    case "writeFile":
      let name = params["name"] as? String ?? "file"
      let b64 = params["b64"] as? String ?? ""
      do {
        try Self.writeFile(name, Data(base64Encoded: b64) ?? Data())
        resolve(id, ["ok": true])
      } catch {
        fail(id, error.localizedDescription)
      }
    case "notebookRead":
      NotebookStore.read { [weak self] result in
        switch result {
        case .success(let obj): self?.resolve(id, obj)
        case .failure(let err): self?.fail(id, err.localizedDescription)
        }
      }
    case "notebookWrite":
      let b64 = params["b64"] as? String ?? ""
      let base = (params["base"] as? NSNumber)?.int64Value ?? -1
      NotebookStore.write(b64: b64, base: base, from: self) { [weak self] result in
        switch result {
        case .success(let obj): self?.resolve(id, obj)
        case .failure(let err): self?.fail(id, err.localizedDescription)
        }
      }
    case "notebookVersion":
      NotebookStore.currentVersion { [weak self] version in
        self?.resolve(id, ["version": version])
      }
    case "notebookFlushed":
      resolve(id, ["ok": true])
      completePendingClose()
    case "offlineLookup":
      NotebookStore.ensureOfflineMigrated {
        OfflineDb.shared.lookup(params) { [weak self] r in self?.finishResult(id, r) }
      }
    case "offlineListPacks":
      NotebookStore.ensureOfflineMigrated {
        OfflineDb.shared.listPacks { [weak self] r in self?.finishResult(id, r) }
      }
    case "offlinePackBytes":
      OfflineDb.shared.packBytes(params["packId"] as? String ?? "") { [weak self] r in self?.finishResult(id, r) }
    case "offlineRemovePack":
      OfflineDb.shared.removePack(params["packId"] as? String ?? "") { [weak self] r in self?.finishResult(id, r) }
    case "offlineBeginPack":
      OfflineDb.shared.beginPack(params["id"] as? String ?? "") { [weak self] r in self?.finishResult(id, r) }
    case "offlineInsertBatch":
      let packId = params["packId"] as? String ?? ""
      let rows = params["rows"] as? [[Any]] ?? []
      OfflineDb.shared.insertBatch(packId: packId, rows: rows) { [weak self] r in self?.finishResult(id, r) }
    case "offlineFinishPack":
      OfflineDb.shared.finishPack(
        id: params["id"] as? String ?? "",
        name: params["name"] as? String ?? "",
        language: params["language"] as? String ?? "",
        source: params["source"] as? String,
        count: (params["count"] as? NSNumber)?.intValue ?? 0
      ) { [weak self] r in self?.finishResult(id, r) }
    case "offlineAbortPack":
      OfflineDb.shared.abortPack(params["packId"] as? String ?? "") { [weak self] r in self?.finishResult(id, r) }
    case "getPendingText":
      pageReady = true
      if (!stripMode) {
        resolve(id, ["text": NSNull(), "origin": NSNull()])
        return
      }
      let text = IncomingStore.text
      let origin = IncomingStore.origin
      IncomingStore.text = nil
      var payload: [String: Any] = [:]
      payload["text"] = text ?? NSNull()
      payload["origin"] = origin ?? NSNull()
      resolve(id, payload)
    case "getPendingRoute":
      pageReady = true
      if stripMode {
        resolve(id, ["route": NSNull()])
        return
      }
      let raw = IncomingStore.pendingRoute
      IncomingStore.pendingRoute = nil
      if let raw = raw, let data = raw.data(using: .utf8),
         let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
        resolve(id, ["route": obj])
      } else {
        resolve(id, ["route": NSNull()])
      }
    case "openUrl":
      if let s = params["url"] as? String, let url = URL(string: s) {
        UIApplication.shared.open(url)
      }
      resolve(id, ["ok": true])
    case "openAuth":
      // Holarky account sign-in; the sheet returns com.phevere.app:/oauth/callback?code=…
      guard let s = params["url"] as? String, let url = URL(string: s) else {
        fail(id, "Bad sign-in address")
        return
      }
      let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "com.phevere.app") { [weak self] callback, error in
        self?.authSession = nil
        if let callback = callback {
          self?.resolve(id, ["url": callback.absoluteString])
        } else if let e = error as? ASWebAuthenticationSessionError, e.code == .canceledLogin {
          self?.fail(id, "cancelled")
        } else {
          self?.fail(id, error?.localizedDescription ?? "Sign-in failed")
        }
      }
      session.presentationContextProvider = self
      authSession = session
      if !session.start() {
        authSession = nil
        fail(id, "Could not open sign-in")
      }
    case "takeAuthCallback":
      // The sheet hands its result straight back, so nothing is ever left waiting.
      resolve(id, ["url": NSNull()])
    case "openWikipedia":
      if let s = params["url"] as? String, let url = URL(string: s) {
        let wiki = WikiViewController(url: url)
        wiki.modalPresentationStyle = .fullScreen
        present(wiki, animated: true)
      }
      resolve(id, ["ok": true])
    case "copy":
      UIPasteboard.general.string = params["text"] as? String
      resolve(id, ["ok": true])
    case "share":
      let text = params["text"] as? String ?? ""
      present(UIActivityViewController(activityItems: [text], applicationActivities: nil), animated: true)
      resolve(id, ["ok": true])
    case "getClipboard":
      resolve(id, ["text": UIPasteboard.general.string ?? ""])
    case "scanOcr":
      pendingOcrId = id
      chooseOcr()
    case "pickFile":
      pendingJsId = id
      exportingFile = false
      let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item])
      picker.delegate = self
      present(picker, animated: true)
    case "saveFile":
      pendingJsId = id
      pendingSaveText = params["text"] as? String ?? ""
      exportingFile = true
      let name = params["name"] as? String ?? "phevere.txt"
      let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(name)
      // Binary files (a scanned picture) come as base64; text files as text.
      if let b64 = params["b64"] as? String, let data = Data(base64Encoded: b64) {
        try? data.write(to: tmp, options: .atomic)
      } else {
        try? pendingSaveText.write(to: tmp, atomically: true, encoding: .utf8)
      }
      let picker = UIDocumentPickerViewController(forExporting: [tmp])
      picker.delegate = self
      present(picker, animated: true)
    case "setFloatingStrip":
      CapturePrefs.floatingStrip = params["enabled"] as? Bool ?? false
      resolve(id, ["ok": true])
    case "getCapturePrefs":
      Notify.granted { ok in
        self.resolve(id, [
          "floatingStrip": CapturePrefs.floatingStrip,
          "canDrawOverlays": false,
          "platform": "ios",
          "notificationsGranted": ok,
          "autoPopup": CapturePrefs.autoPopup
        ])
      }
    case "setAutoPopup":
      CapturePrefs.autoPopup = params["enabled"] as? Bool ?? false
      resolve(id, ["ok": true])
    case "openPopup":
      let text = (params["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      if !text.isEmpty { openPopup(text, rect: Self.rect(params["rect"] as? [String: Any])) }
      resolve(id, ["ok": true])
    case "speechVoices":
      resolve(id, Self.voiceStatus())
    case "cancelSpeechDownload":
      NeuralModels.cancel()
      resolve(id, Self.voiceStatus())
    case "setSpeechVoice":
      NeuralModels.choose(params["id"] as? String ?? "")
      resolve(id, Self.voiceStatus())
    case "requestOverlayPermission":
      resolve(id, ["ok": true])
    case "requestNotifications":
      Notify.request { ok in
        self.resolve(id, ["ok": true, "granted": ok])
      }
    case "openNotificationSettings":
      Notify.openSettings()
      resolve(id, ["ok": true])
    case "speak":
      let text = (params["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let lang = params["lang"] as? String ?? "en-US"
      let rate = params["rate"] as? Double ?? 1
      finishSpeak(ok: true)
      stopPlayback()
      synth.stopSpeaking(at: .immediate)
      speakToken += 1
      let volume = Float(min(1, params["volume"] as? Double ?? 1))  // gain 0–2; playback tops out at 1
      let baseLang = lang.lowercased().split(whereSeparator: { $0 == "-" || $0 == "_" }).first.map(String.init) ?? "en"
      let hasCjk = text.unicodeScalars.contains { ($0.value >= 0x3400 && $0.value <= 0x9fff) || ($0.value >= 0x3040 && $0.value <= 0x30ff) || ($0.value >= 0xac00 && $0.value <= 0xd7af) }
      let kokoroSupported = !hasCjk && ["en", "fr", "es", "it", "pt", "hi"].contains(baseLang)
      if params["phonemes"] as? Bool != true, !text.isEmpty, kokoroSupported, let variant = NeuralModels.active() {
        // Neural voice: Kokoro renders a WAV off the main thread; the Apple voice covers a failure.
        pendingSpeakId = id
        let token = speakToken
        KokoroVoice.shared.synthesize(text, lang: lang, rate: rate, variant: variant) { [weak self] wave in
          guard let self = self, token == self.speakToken else { return }
          if let wave = wave {
            self.play(wave, rate: 1, volume: volume)
          } else {
            self.speakSystem(id: id, params: params, text: text, lang: lang, rate: rate, volume: volume)
          }
        }
      } else {
        speakSystem(id: id, params: params, text: text, lang: lang, rate: rate, volume: volume)
      }
    case "playUrl":
      finishSpeak(ok: true)
      stopPlayback()
      speakToken += 1
      pendingSpeakId = id
      if let s = params["url"] as? String, let url = URL(string: s) {
        play(url, rate: Float(params["rate"] as? Double ?? 1), volume: Float(min(1, params["volume"] as? Double ?? 1)))
      } else {
        failSpeak("Invalid audio URL")
      }
    case "stopAudio":
      speakToken += 1
      stopPlayback()
      synth.stopSpeaking(at: .immediate)
      finishSpeak(ok: true)
      resolve(id, ["ok": true])
    case "notify":
      let routeJson = Self.extractRouteJson(params["route"])
      Notify.post(
        title: params["title"] as? String ?? "Phevere",
        body: params["body"] as? String ?? "",
        routeJson: routeJson
      )
      resolve(id, ["ok": true])
    case "setBackEnabled":
      edgeBack?.isEnabled = params["on"] as? Bool ?? false
      resolve(id, ["ok": true])
    case "closeStrip":
      resolve(id, ["ok": true])
      flushThen { [weak self] in
        self?.dismiss(animated: true)
      }
    case "expandStrip":
      if let q = params["q"] as? String, !q.isEmpty {
        IncomingStore.text = q
        IncomingStore.origin = "search"
      }
      resolve(id, ["ok": true])
      flushThen { [weak self] in
        self?.dismiss(animated: true) {
          NotificationCenter.default.post(name: .phevereExpand, object: nil)
        }
      }
    default:
      fail(id, "Unknown method \(method)")
    }
  }

  /** Configure audio playback so pronunciations are heard even when the iPhone silent switch is on. */
  private func activateAudioSession() {
    let session = AVAudioSession.sharedInstance()
    try? session.setCategory(.playback)
    try? session.setActive(true)
  }

  /** Apple voices; an IPA chip always speaks here, as Android's eSpeak reads [[phonemes]]. */
  private func speakSystem(id: String, params: [String: Any], text: String, lang: String, rate: Double, volume: Float) {
    pendingSpeakId = id
    activateAudioSession()
    let utterance: AVSpeechUtterance?
    if params["phonemes"] as? Bool == true {
      utterance = Self.ipaUtterance(ipa: params["ipa"] as? String ?? "", word: params["word"] as? String ?? "")
    } else {
      utterance = text.isEmpty ? nil : AVSpeechUtterance(string: text)
    }
    guard let u = utterance else {
      finishSpeak(ok: true)
      return
    }
    u.voice = Self.voice(for: lang)
    u.rate = Float(min(1.0, max(0.35, rate * 0.5)))
    u.volume = volume
    synth.speak(u)
  }

  /** Plays a pronunciation clip or a Neural voice's WAV; rejects immediately on load/format errors. */
  private func play(_ url: URL, rate: Float, volume: Float) {
    stopPlayback()
    activateAudioSession()
    let item = AVPlayerItem(url: url)
    let current = AVPlayer(playerItem: item)
    player = current
    playerEnd = NotificationCenter.default.addObserver(
      forName: .AVPlayerItemDidPlayToEndTime,
      object: item,
      queue: .main
    ) { [weak self] _ in
      guard let self = self, self.player === current else { return }
      self.stopPlayback()
      self.finishSpeak(ok: true)
    }
    playerFail = NotificationCenter.default.addObserver(
      forName: .AVPlayerItemFailedToPlayToEndTime,
      object: item,
      queue: .main
    ) { [weak self] note in
      guard let self = self, self.player === current else { return }
      let err = (note.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error)?.localizedDescription
        ?? item.error?.localizedDescription
        ?? "Could not play audio"
      self.stopPlayback()
      self.failSpeak(err)
    }
    playerStatusObs = item.observe(\.status, options: [.initial, .new]) { [weak self] observed, _ in
      if observed.status == .readyToPlay {
        DispatchQueue.main.async {
          guard let self = self, self.player === current else { return }
          self.playerTimeout?.cancel()
          self.playerTimeout = nil
        }
        return
      }
      guard observed.status == .failed else { return }
      let msg = observed.error?.localizedDescription ?? "Could not play audio"
      DispatchQueue.main.async {
        guard let self = self, self.player === current else { return }
        self.stopPlayback()
        self.failSpeak(msg)
      }
    }
    if !url.isFileURL {
      let timeout = DispatchWorkItem { [weak self] in
        guard let self = self, self.player === current else { return }
        self.stopPlayback()
        self.failSpeak("Audio playback timed out")
      }
      playerTimeout = timeout
      DispatchQueue.main.asyncAfter(deadline: .now() + 4.5, execute: timeout)
    }
    current.volume = volume
    current.play()
    if rate > 0 { current.rate = rate }
  }

  fileprivate func notifyNotebookChanged(_ version: Int64) {
    let js = "window.__pvNotebookChanged && window.__pvNotebookChanged(\(version))"
    web?.evaluateJavaScript(js, completionHandler: nil)
  }

  private func completePendingClose() {
    guard let run = pendingClose else { return }
    pendingClose = nil
    pendingCloseWork?.cancel()
    pendingCloseWork = nil
    run()
  }

  private func flushThen(_ action: @escaping () -> Void) {
    guard let web = web else {
      action()
      return
    }
    if pendingClose != nil { return }
    pendingClose = action
    let timeout = DispatchWorkItem { [weak self] in
      self?.completePendingClose()
    }
    pendingCloseWork = timeout
    DispatchQueue.main.asyncAfter(deadline: .now() + 4.0, execute: timeout)
    web.evaluateJavaScript("window.__pvFlushNotebook ? window.__pvFlushNotebook() : false") { [weak self] value, _ in
      if (value as? Bool) != true {
        self?.completePendingClose()
      }
    }
  }

  private func alertPresenter() -> UIViewController? {
    guard view.window != nil else { return nil }
    var host: UIViewController = self
    while let next = host.presentedViewController {
      if next.isBeingDismissed { return nil }
      host = next
    }
    return host.isBeingDismissed ? nil : host
  }

  func webView(
    _ webView: WKWebView,
    runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping (Bool) -> Void
  ) {
    guard let host = alertPresenter() else {
      completionHandler(false)
      return
    }
    let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
    alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
    host.present(alert, animated: true)
  }

  func webView(
    _ webView: WKWebView,
    runJavaScriptAlertPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping () -> Void
  ) {
    guard let host = alertPresenter() else {
      completionHandler()
      return
    }
    let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
    host.present(alert, animated: true)
  }

  func webView(
    _ webView: WKWebView,
    createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction,
    windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if navigationAction.targetFrame == nil,
       let url = navigationAction.request.url,
       let scheme = url.scheme?.lowercased(),
       scheme == "http" || scheme == "https" || scheme == "mailto" {
      UIApplication.shared.open(url)
    }
    return nil
  }

  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    view.window ?? ASPresentationAnchor()
  }

  private func chooseOcr() {
    let sheet = UIAlertController(title: "Scan text", message: nil, preferredStyle: .actionSheet)
    sheet.addAction(UIAlertAction(title: "Camera", style: .default) { _ in
      guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
        self.fail(self.pendingOcrId, "Camera unavailable")
        return
      }
      let picker = UIImagePickerController()
      picker.sourceType = .camera
      picker.delegate = self
      self.present(picker, animated: true)
    })
    sheet.addAction(UIAlertAction(title: "Photo", style: .default) { _ in
      var conf = PHPickerConfiguration()
      conf.filter = .images
      conf.selectionLimit = 1
      let picker = PHPickerViewController(configuration: conf)
      picker.delegate = self
      self.present(picker, animated: true)
    })
    sheet.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in
      self.fail(self.pendingOcrId, "Cancelled")
    })
    present(sheet, animated: true)
  }

  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    picker.dismiss(animated: true)
    guard let provider = results.first?.itemProvider, provider.canLoadObject(ofClass: UIImage.self) else {
      fail(pendingOcrId, "No image")
      return
    }
    provider.loadObject(ofClass: UIImage.self) { obj, _ in
      DispatchQueue.main.async {
        self.recognize(obj as? UIImage)
      }
    }
  }

  func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
    picker.dismiss(animated: true)
    fail(pendingOcrId, "Cancelled")
  }

  func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
    picker.dismiss(animated: true)
    recognize(info[.originalImage] as? UIImage)
  }

  private func recognize(_ image: UIImage?) {
    guard let image = image else {
      fail(pendingOcrId, "No image")
      return
    }
    let work = Self.fitted(image, maxEdge: 1600)
    guard let cg = work.cgImage else {
      fail(pendingOcrId, "No image")
      return
    }
    let req = VNRecognizeTextRequest { request, error in
      if let error = error {
        self.fail(self.pendingOcrId, error.localizedDescription)
        return
      }
      let obs = (request.results as? [VNRecognizedTextObservation]) ?? []
      var words: [[String: Any]] = []
      // Lines for the in-place text view: corners from the top-left, clockwise, as fractions of
      // the picture with y down; each word's corners likewise, punctuation kept with its word.
      var lines: [[String: Any]] = []
      func corners(_ r: VNRectangleObservation) -> [Double] {
        return [r.topLeft, r.topRight, r.bottomRight, r.bottomLeft].flatMap { [Double($0.x), Double(1 - $0.y)] }
      }
      // Vision reports lines; split each into words with their own boxes, as ML Kit does,
      // and number the lines so the page can rebuild spaces and line breaks.
      for (lineNo, o) in obs.enumerated() {
        guard let candidate = o.topCandidates(1).first else { continue }
        let line = candidate.string
        var found = false
        line.enumerateSubstrings(in: line.startIndex..<line.endIndex, options: .byWords) { word, range, _, _ in
          guard let word = word, let box = (try? candidate.boundingBox(for: range))?.boundingBox else { return }
          words.append(["t": word, "x": box.origin.x, "y": 1 - box.origin.y - box.height,
                        "w": box.width, "h": box.height, "l": lineNo])
          found = true
        }
        var lineWords: [[String: Any]] = []
        for token in line.split(whereSeparator: { $0.isWhitespace }) {
          if let b = try? candidate.boundingBox(for: token.startIndex..<token.endIndex) {
            lineWords.append(["t": String(token), "q": corners(b), "c": Double(candidate.confidence)])
          }
        }
        lines.append(["t": line, "q": corners(o), "c": Double(candidate.confidence), "w": lineWords])
        let whole = line.trimmingCharacters(in: .whitespacesAndNewlines)
        if !found && !whole.isEmpty {
          let b = o.boundingBox
          words.append(["t": whole, "x": b.origin.x, "y": 1 - b.origin.y - b.height, "w": b.width, "h": b.height, "l": lineNo])
        }
      }
      let jpeg = work.jpegData(compressionQuality: 0.78)?.base64EncodedString() ?? ""
      self.resolve(self.pendingOcrId, [
        "jpeg": jpeg,
        "width": Int(work.size.width),
        "height": Int(work.size.height),
        "words": words,
        "lines": lines,
        "engine": "vision"
      ])
    }
    req.recognitionLevel = .accurate
    req.recognitionLanguages = ["en-US", "zh-Hans", "zh-Hant"]
    let handler = VNImageRequestHandler(cgImage: cg, options: [:])
    DispatchQueue.global(qos: .userInitiated).async {
      try? handler.perform([req])
    }
  }

  private static func fitted(_ image: UIImage, maxEdge: CGFloat) -> UIImage {
    let w = image.size.width
    let h = image.size.height
    let edge = max(w, h)
    if edge <= maxEdge { return image }
    let s = maxEdge / edge
    let size = CGSize(width: w * s, height: h * s)
    UIGraphicsBeginImageContextWithOptions(size, true, 1)
    image.draw(in: CGRect(origin: .zero, size: size))
    let out = UIGraphicsGetImageFromCurrentImageContext() ?? image
    UIGraphicsEndImageContext()
    return out
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    exportingFile = false
    pendingSaveText = ""
    let id = pendingJsId
    pendingJsId = nil
    fail(id, "Cancelled")
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    let id = pendingJsId
    pendingJsId = nil
    guard let url = urls.first else {
      exportingFile = false
      pendingSaveText = ""
      fail(id, "Cancelled")
      return
    }
    let _ = url.startAccessingSecurityScopedResource()
    defer { url.stopAccessingSecurityScopedResource() }
    if exportingFile {
      exportingFile = false
      pendingSaveText = ""
      resolve(id, ["ok": true])
      return
    }
    do {
      let data = try Data(contentsOf: url)
      resolve(id, [
        "name": url.lastPathComponent,
        "text": String(data: data, encoding: .utf8) ?? "",
        "b64": data.base64EncodedString()
      ])
    } catch {
      fail(id, error.localizedDescription)
    }
  }

  func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
    guard let url = urlSchemeTask.request.url else { return }
    var path = url.path
    if path.isEmpty || path == "/" { path = "/index.html" }
    guard let root = Bundle.main.resourceURL?.appendingPathComponent("public") else {
      urlSchemeTask.didFailWithError(NSError(domain: "phevere", code: 404))
      return
    }
    let file = root.appendingPathComponent(String(path.dropFirst()))
    guard let data = try? Data(contentsOf: file) else {
      urlSchemeTask.didFailWithError(NSError(domain: "phevere", code: 404))
      return
    }
    let mime = Self.mime(file.pathExtension)
    let resp = URLResponse(url: url, mimeType: mime, expectedContentLength: data.count, textEncodingName: "utf-8")
    urlSchemeTask.didReceive(resp)
    urlSchemeTask.didReceive(data)
    urlSchemeTask.didFinish()
  }

  func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    finishSpeak(ok: true)
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    finishSpeak(ok: true)
  }

  private func finishSpeak(ok: Bool) {
    guard let id = pendingSpeakId else { return }
    pendingSpeakId = nil
    resolve(id, ["ok": ok])
  }

  private func failSpeak(_ message: String) {
    guard let id = pendingSpeakId else { return }
    pendingSpeakId = nil
    fail(id, message)
  }

  private func stopPlayback() {
    playerTimeout?.cancel()
    playerTimeout = nil
    playerStatusObs?.invalidate()
    playerStatusObs = nil
    if let obs = playerEnd {
      NotificationCenter.default.removeObserver(obs)
      playerEnd = nil
    }
    if let obs = playerFail {
      NotificationCenter.default.removeObserver(obs)
      playerFail = nil
    }
    player?.pause()
    player = nil
  }

  private func pushInsets() {
    let i = view.safeAreaInsets
    let t = stripMode ? 0 : i.top
    let js = "window.__pvInsets={top:\(t),bottom:\(i.bottom),left:\(i.left),right:\(i.right)};"
      + "var s=document.documentElement.style;s.setProperty('--pv-inset-top','\(t)px');"
      + "s.setProperty('--pv-inset-bottom','\(i.bottom)px');s.setProperty('--pv-inset-left','\(i.left)px');"
      + "s.setProperty('--pv-inset-right','\(i.right)px');"
    web?.evaluateJavaScript(js, completionHandler: nil)
  }

  private func resolve(_ id: String?, _ obj: [String: Any]) {
    guard let id = id else { return }
    guard let data = try? JSONSerialization.data(withJSONObject: obj),
          let json = String(data: data, encoding: .utf8) else { return }
    let js = "window.__pvResolve && window.__pvResolve(\(Self.jsonString(id)), \(Self.jsonString(json)))"
    DispatchQueue.main.async { [weak self] in self?.web?.evaluateJavaScript(js, completionHandler: nil) }
  }

  private func fail(_ id: String?, _ msg: String) {
    resolve(id, ["error": msg])
  }

  private func finishResult(_ id: String, _ result: Result<[String: Any], Error>) {
    switch result {
    case .success(let obj): resolve(id, obj)
    case .failure(let err): fail(id, err.localizedDescription)
    }
  }

  private static func jsonString(_ s: String) -> String {
    let data = try? JSONSerialization.data(withJSONObject: s, options: .fragmentsAllowed)
    return String(data: data ?? Data("\"\"".utf8), encoding: .utf8) ?? "\"\""
  }

  private static func extractRouteJson(_ raw: Any?) -> String? {
    if let dict = raw as? [String: Any],
       let data = try? JSONSerialization.data(withJSONObject: dict),
       let s = String(data: data, encoding: .utf8), !s.isEmpty {
      return s
    }
    if let s = raw as? String {
      let trimmed = s.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmed.isEmpty,
            let data = trimmed.data(using: .utf8),
            let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let norm = try? JSONSerialization.data(withJSONObject: obj),
            let out = String(data: norm, encoding: .utf8) else { return nil }
      return out
    }
    return nil
  }

  private static func docs() -> URL {
    FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
  }

  private static func safeName(_ name: String) -> String {
    name.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "..", with: "_")
  }

  private static func readFile(_ name: String) -> Data? {
    try? Data(contentsOf: docs().appendingPathComponent(safeName(name)))
  }

  private static func writeFile(_ name: String, _ data: Data) throws {
    try data.write(to: docs().appendingPathComponent(safeName(name)))
  }

  private static func mime(_ ext: String) -> String {
    switch ext.lowercased() {
    case "html": return "text/html"
    case "js": return "text/javascript"
    case "css": return "text/css"
    case "json": return "application/json"
    case "wasm": return "application/wasm"
    case "png": return "image/png"
    case "svg": return "image/svg+xml"
    case "woff2": return "font/woff2"
    case "woff": return "font/woff"
    default: return "application/octet-stream"
    }
  }

  /**
   * The word, pronounced as its IPA through AVSpeechSynthesisIPANotationAttribute. Slashes
   * and brackets are stripped; Apple's notation does not use them.
   */
  private static func ipaUtterance(ipa: String, word: String) -> AVSpeechUtterance? {
    let clean = ipa.trimmingCharacters(in: CharacterSet(charactersIn: "/[] \t\n"))
    let label = word.isEmpty ? clean : word
    if label.isEmpty { return nil }
    if clean.isEmpty { return AVSpeechUtterance(string: label) }
    let key = NSAttributedString.Key(rawValue: AVSpeechSynthesisIPANotationAttribute)
    return AVSpeechUtterance(attributedString: NSAttributedString(string: label, attributes: [key: clean]))
  }

  /** English voices installed on the phone, best quality first, novelty voices left out. */
  private static func englishVoices() -> [AVSpeechSynthesisVoice] {
    AVSpeechSynthesisVoice.speechVoices()
      .filter { $0.language == "en-US" || $0.language == "en-GB" }
      .filter { voice in
        if #available(iOS 17.0, *) { return !voice.voiceTraits.contains(.isNoveltyVoice) }
        return true
      }
      .sorted { a, b in
        a.quality.rawValue != b.quality.rawValue ? a.quality.rawValue > b.quality.rawValue : a.name < b.name
      }
  }

  /** The chosen voice when it speaks this accent; otherwise the best installed voice for it. */
  private static func voice(for lang: String) -> AVSpeechSynthesisVoice? {
    let normalized = lang.lowercased() == "en" ? "en-US" : lang
    let chosen = CapturePrefs.speechVoice
    if !chosen.isEmpty, let v = AVSpeechSynthesisVoice(identifier: chosen), v.language == normalized { return v }
    return englishVoices().first { $0.language == normalized } ?? AVSpeechSynthesisVoice(language: normalized)
  }

  /** Apple voices as plain rows, plus the Neural downloads in Android's status shape. */
  private static func voiceStatus() -> [String: Any] {
    var rows: [[String: String]] = [["id": "", "name": "Automatic", "detail": "Default for each accent"]]
    for v in englishVoices() {
      let accent = v.language == "en-GB" ? "UK" : "US"
      var quality = v.quality == .enhanced ? "Enhanced" : "Default"
      if #available(iOS 16.0, *), v.quality == .premium { quality = "Premium" }
      rows.append(["id": v.identifier, "name": v.name, "detail": "\(accent) · \(quality)"])
    }
    let chosen = CapturePrefs.speechVoice
    // A Neural voice counts as selected once it is installed; until then Automatic speaks.
    let selected = NeuralVariant(rawValue: chosen) == nil ? chosen : NeuralModels.active()?.rawValue ?? ""
    var status = NeuralModels.status()
    status["selected"] = selected
    status["rows"] = rows
    return status
  }

  /** Decode in the charset the server declared (GBK, Latin-1…); UTF-8 when it names none. */
  private static func decode(_ bytes: Data, charset: String?) -> String {
    var encoding = String.Encoding.utf8
    if let name = charset {
      let cf = CFStringConvertIANACharSetNameToEncoding(name as CFString)
      if cf != kCFStringEncodingInvalidId {
        encoding = String.Encoding(rawValue: CFStringConvertEncodingToNSStringEncoding(cf))
      }
    }
    return String(data: bytes, encoding: encoding) ?? String(decoding: bytes, as: UTF8.self)
  }

  private static func http(_ params: [String: Any], done: @escaping (Result<[String: Any], Error>) -> Void) {
    guard let urlStr = params["url"] as? String, let url = URL(string: urlStr) else {
      done(.failure(NSError(domain: "phevere", code: 400, userInfo: [NSLocalizedDescriptionKey: "bad url"])))
      return
    }
    var req = URLRequest(url: url)
    req.httpMethod = (params["method"] as? String) ?? "GET"
    let timeoutMs = (params["timeoutMs"] as? Double) ?? 8000
    req.timeoutInterval = timeoutMs / 1000.0
    if let headers = params["headers"] as? [String: String] {
      for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
    }
    if let body = params["body"] as? String, req.httpMethod != "GET" {
      req.httpBody = body.data(using: .utf8)
    }
    let asBytes = (params["responseType"] as? String) == "bytes"
    URLSession.shared.dataTask(with: req) { data, resp, err in
      if let err = err { done(.failure(err)); return }
      let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
      let ct = (resp as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Type") ?? ""
      let bytes = data ?? Data()
      if asBytes {
        done(.success(["status": status, "contentType": ct, "b64": bytes.base64EncodedString()]))
      } else {
        done(.success(["status": status, "contentType": ct, "text": Self.decode(bytes, charset: resp?.textEncodingName)]))
      }
    }.resume()
  }
}
