/**
 * Windows selection backend.
 *
 * UI Automation is the producer. After a drag / double-click the capture chain
 * matches macOS (ax_selection_monitor.mm) as closely as the platform allows:
 *   1. TextPattern GetSelection on focused / point / ancestors
 *      (AXSelectedText / range string)
 *   2. WM_GETOBJECT poke so Chromium builds a UIA tree, settle, retry + a
 *      bounded Document/TextPattern search (AXManualAccessibility + text-markers)
 *   3. skipped — no Apple Events analog; macOS only uses AppleScript for
 *      Safari/Chrome-family, not Electron editors such as Cursor
 *   5. Silent copy keystroke + clipboard restore (last resort). Terminals
 *      get Ctrl+Insert instead of Ctrl+C: in a terminal Ctrl+C with nothing
 *      selected interrupts the running program, and Ctrl+Insert is the copy
 *      key Windows Terminal, conhost and mintty bind that never does.
 *
 * Env: PHEVERE_DEBUG_UIA=1  PHEVERE_DISABLE_INPUT_GATE=1
 */

#include <napi.h>
#include <windows.h>
#include <UIAutomation.h>
#include <UIAutomationClient.h>
#include <atlbase.h>
#include <string>
#include <thread>
#include <atomic>
#include <cstdint>
#include <functional>
#include <iostream>
#include <chrono>
#include <mutex>
#include <condition_variable>
#include <memory>

#ifndef UiaRootObjectId
#define UiaRootObjectId static_cast<DWORD>(-25)
#endif

// Forward declaration of the handler class
class UIAutomationEventHandler;

class UIAutomationSelectionMonitor {
private:
    std::atomic<bool> running{false};
    std::thread monitor_thread;
    std::atomic<DWORD> monitor_thread_id{0};
    std::function<void(std::string, int, int)> callback;
    std::string last_selection;
    
    // UIA object (will be created and used only on the monitor thread)
    CComPtr<IUIAutomation> pAutomation;

    // Static instance pointer for the event handler to call back into the class
    static UIAutomationSelectionMonitor* instance;
    struct EventTarget {
        std::mutex mutex;
        UIAutomationSelectionMonitor* monitor = nullptr;
    };
    std::shared_ptr<EventTarget> eventTarget = std::make_shared<EventTarget>();
    std::thread capture_thread;
    std::mutex capture_mutex;
    std::condition_variable capture_ready;
    bool capture_pending = false;
    std::atomic<bool> capture_in_flight{false};
    int capture_x = 0;
    int capture_y = 0;
    uint64_t pending_capture_gen = 0;

    // Debouncing mechanism
    std::thread debounce_thread;
    std::atomic<bool> debounce_running{false};
    std::mutex debounce_mutex;
    std::string pending_selection;

    static bool looksLikeTypingGrowth(const std::string& a, const std::string& b);
    int pending_x = 0;
    int pending_y = 0;
    std::chrono::steady_clock::time_point last_selection_time;
    static constexpr int DEBOUNCE_DELAY_MS = 500; // 500ms delay like Youdao Dictionary
    static constexpr int kPostMouseUpSettleMs = 100;
    static constexpr int kUiaEnableSettleMs = 140; // same as macOS kAxEnableSettleMs
    static constexpr int kClipboardPasteWaitMs = 120;
    // Reject absurdly large payloads (a whole document is never a lookup query)
    static constexpr size_t MAX_SELECTION_BYTES = 8000;
    // Debug flag (enabled via env var PHEVERE_DEBUG_UIA=1)
    static bool debugEnabled;

    // Mouse hook and fallback tracking
    HHOOK hMouseHook = nullptr;
    HHOOK hKeyboardHook = nullptr;
    static POINT mouseDownPt;
    static std::atomic<bool> mouseDownOwnProcess;
    std::mutex drag_mutex;
    RECT pending_drag_rect = { 0, 0, 0, 0 };
    HWND pending_drag_hwnd = nullptr;
    long long pending_drag_ms = 0;
    RECT captured_drag_rect = { 0, 0, 0, 0 };
    HWND captured_drag_hwnd = nullptr;
    std::string captured_drag_text;
    long long captured_drag_ms = 0;
    // Last time UIA returned non-empty selected text (or a Phevere-owned HWND).
    // Empty TextSelectionChanged must not stamp this, or Chromium webviews
    // (Cursor agent chat) abort the drag Ctrl+C fallback.
    static std::atomic<long long> lastUiaEventTime;
    
    // Double-click detection and thread synchronization
    static POINT lastClickPt;
    static std::chrono::steady_clock::time_point lastClickTime;
    static std::atomic<uint64_t> capture_gen;

    // Input gate: a UIA selection event is only trusted when the user actually
    // performed a selection gesture, and is not in the middle of typing.
    static constexpr long long USER_GESTURE_WINDOW_MS = 1500;
    static constexpr long long TYPING_QUIET_MS = 700;
    static std::atomic<long long> lastSelectGestureMs;
    static std::atomic<long long> lastTypingMs;
    static std::atomic<uint64_t> typingSeq;
    static std::atomic<bool> leftButtonDown;
    static bool inputGateDisabled;

    static long long nowMs();
    static bool isUserSelectionGesture();
    
    void triggerSyntheticCopyFallback(int x, int y, uint64_t gen, bool terminal);
    static bool isTerminalWindow(HWND hwnd);
    static bool isXtermElement(IUIAutomationElement* element, IUIAutomation* uia);
    void runCaptureChain(int x, int y, uint64_t gen);
    static LRESULT CALLBACK LowLevelMouseProc(int nCode, WPARAM wParam, LPARAM lParam);
    static LRESULT CALLBACK LowLevelKeyboardProc(int nCode, WPARAM wParam, LPARAM lParam);

public:
    UIAutomationSelectionMonitor() {
        instance = this;
        // Enable debug only when explicitly requested
        const char* dbg = std::getenv("PHEVERE_DEBUG_UIA");
        debugEnabled = (dbg && std::string(dbg) == "1");
        const char* gateOff = std::getenv("PHEVERE_DISABLE_INPUT_GATE");
        inputGateDisabled = (gateOff && std::string(gateOff) == "1");
        // COM will be initialized on the dedicated thread, not here.
        if (debugEnabled) std::cout << "[UIA] Constructor called" << std::endl;
    }

    ~UIAutomationSelectionMonitor() {
        stop();
        if (instance == this) {
            instance = nullptr;
        }
        if (debugEnabled) std::cout << "[UIA] Destructor called" << std::endl;
    }

    void set_callback(std::function<void(std::string, int, int)> cb) {
        callback = cb;
        if (debugEnabled) std::cout << "[UIA] Callback set successfully" << std::endl;
    }

    bool start() {
        if (running.load()) {
            if (debugEnabled) std::cout << "[UIA] Already running" << std::endl;
            return true;
        }

        if (debugEnabled) std::cout << "[UIA] Starting UIAutomation selection monitoring..." << std::endl;
        running.store(true);
        debounce_running.store(true);
        {
            std::lock_guard<std::mutex> lock(eventTarget->mutex);
            eventTarget->monitor = this;
        }
        capture_thread = std::thread(&UIAutomationSelectionMonitor::captureLoop, this);
        
        // Start the dedicated monitor thread
        monitor_thread = std::thread(&UIAutomationSelectionMonitor::monitorLoop, this);
        
        // Start the debounce thread
        debounce_thread = std::thread(&UIAutomationSelectionMonitor::debounceLoop, this);
        
        return true;
    }

    void stop() {
        if (!running.exchange(false)) {
            return; // Already stopped or stopping
        }

        if (debugEnabled) std::cout << "[UIA] Stopping UIAutomation selection monitoring..." << std::endl;
        
        debounce_running.store(false);
        capture_gen.fetch_add(1);
        {
            // Pair the stop notification with the worker's wait mutex so it
            // cannot be lost between the predicate check and entering wait.
            std::lock_guard<std::mutex> lock(capture_mutex);
            capture_pending = false;
        }
        capture_ready.notify_all();

        if (monitor_thread_id != 0) {
            PostThreadMessage(monitor_thread_id, WM_QUIT, 0, 0);
        }
        if (monitor_thread.joinable()) monitor_thread.join();
        monitor_thread_id = 0;
        {
            // UIA can deliver a callback already in flight after unregistering.
            std::lock_guard<std::mutex> lock(eventTarget->mutex);
            eventTarget->monitor = nullptr;
        }
        if (capture_thread.joinable()) capture_thread.join();
        if (debounce_thread.joinable()) debounce_thread.join();
        {
            std::lock_guard<std::mutex> lock(capture_mutex);
            capture_pending = false;
        }
        capture_in_flight.store(false);
        {
            std::lock_guard<std::mutex> lock(debounce_mutex);
            pending_selection.clear();
        }
        {
            std::lock_guard<std::mutex> lock(drag_mutex);
            pending_drag_ms = 0;
            pending_drag_hwnd = nullptr;
            captured_drag_ms = 0;
            captured_drag_hwnd = nullptr;
            captured_drag_text.clear();
        }
        
        if (debugEnabled) std::cout << "[UIA] Selection monitoring stopped" << std::endl;
    }

    /** Cancel any in-flight capture / debounced selection and clear non-UIA drag state. */
    void cancelPendingCaptureAndDrag() {
        capture_gen.fetch_add(1);
        {
            std::lock_guard<std::mutex> lock(capture_mutex);
            capture_pending = false;
        }
        capture_ready.notify_one();
        {
            std::lock_guard<std::mutex> lock(debounce_mutex);
            pending_selection.clear();
        }
        {
            std::lock_guard<std::mutex> lock(drag_mutex);
            pending_drag_ms = 0;
            pending_drag_hwnd = nullptr;
            captured_drag_ms = 0;
            captured_drag_hwnd = nullptr;
            captured_drag_text.clear();
        }
    }

    bool is_selection_pending() {
        if (capture_in_flight.load()) return true;
        std::lock_guard<std::mutex> lock(debounce_mutex);
        return !pending_selection.empty();
    }

    bool match_captured_drag(POINT pt, HWND ptRootHwnd, std::string& outText) {
        std::lock_guard<std::mutex> lock(drag_mutex);
        if (captured_drag_ms == 0 || captured_drag_text.empty()) return false;
        if (captured_drag_hwnd && ptRootHwnd && captured_drag_hwnd != ptRootHwnd) return false;
        if (nowMs() - captured_drag_ms > 60000) return false;
        if (pt.x >= captured_drag_rect.left && pt.x <= captured_drag_rect.right &&
            pt.y >= captured_drag_rect.top && pt.y <= captured_drag_rect.bottom) {
            outText = captured_drag_text;
            return true;
        }
        return false;
    }

    static uint64_t get_typing_seq() {
        return typingSeq.load();
    }

    std::string get_current_selection() {
        std::lock_guard<std::mutex> lock(debounce_mutex);
        return last_selection;
    }

    void test_focused_element() {
        if (debugEnabled) std::cout << "[UIA] test_focused_element is best handled by events in a multi-threaded model." << std::endl;
    }

private:
    void monitorLoop(); 
    void captureLoop();
    void handleSelectionChanged(IUIAutomationElement* sender);
    void debounceLoop();
    void updatePendingSelection(const std::string& newSelection, int x, int y);

    std::string getTextPatternSelection(IUIAutomationElement* element);
    std::string getSelectedTextFromElement(IUIAutomationElement* element);
    std::string getSelectedTextFromElement(IUIAutomationElement* element, IUIAutomation* uia);
    std::string getSelectedTextFromFocusedOrPoint();
    std::string getSelectedTextFromFocusedOrPoint(IUIAutomation* uia);
    CComPtr<IUIAutomationElement> findAncestorWithTextPattern(IUIAutomationElement* start);
    CComPtr<IUIAutomationElement> findAncestorWithTextPattern(IUIAutomationElement* start, IUIAutomation* uia);
    std::string findDocumentOrTextPatternSelection(IUIAutomation* uia, IUIAutomationElement* start);
    bool elementIsPassword(IUIAutomationElement* element);
    bool isPasswordChain(IUIAutomationElement* start, IUIAutomation* uia);
    static bool elementTooLargeForScan(IUIAutomationElement* element);
    static void pokeChromiumUia(POINT pt);
    bool getSelectionCenter(IUIAutomationElement* element, int& outX, int& outY);
    bool isFromCurrentProcess(IUIAutomationElement* element);

    class UIAutomationEventHandler : public IUIAutomationEventHandler {
    private:
        LONG refCount;
        std::shared_ptr<EventTarget> target;
    public:
        explicit UIAutomationEventHandler(std::shared_ptr<EventTarget> target)
            : refCount(1), target(std::move(target)) {}
        ~UIAutomationEventHandler() {}

        ULONG STDMETHODCALLTYPE AddRef() override { return InterlockedIncrement(&refCount); }
        ULONG STDMETHODCALLTYPE Release() override {
            LONG newCount = InterlockedDecrement(&refCount);
            if (newCount == 0) delete this;
            return newCount;
        }
        HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppvObject) override {
            if (riid == IID_IUnknown || riid == IID_IUIAutomationEventHandler) {
                *ppvObject = this;
                AddRef();
                return S_OK;
            }
            *ppvObject = nullptr;
            return E_NOINTERFACE;
        }

        HRESULT STDMETHODCALLTYPE HandleAutomationEvent(IUIAutomationElement* sender, EVENTID eventId) override {
            // Only TextSelectionChanged is a selection signal. TextChanged /
            // TextEdit_TextChanged fire on every keystroke and on any control
            // whose text is repainted (status bars, progress labels), which is
            // the main source of spurious popups.
            std::lock_guard<std::mutex> lock(target->mutex);
            if (target->monitor && target->monitor->running.load() && eventId == UIA_Text_TextSelectionChangedEventId) {
                target->monitor->handleSelectionChanged(sender);
            } else {
                if (UIAutomationSelectionMonitor::debugEnabled) std::cout << "[UIA] [?] UNKNOWN EVENT: " << eventId << std::endl;
            }
            return S_OK;
        }
    };
};
bool UIAutomationSelectionMonitor::debugEnabled = false;
bool UIAutomationSelectionMonitor::inputGateDisabled = false;

// Define static variables
UIAutomationSelectionMonitor* UIAutomationSelectionMonitor::instance = nullptr;
POINT UIAutomationSelectionMonitor::mouseDownPt = {0, 0};
std::atomic<bool> UIAutomationSelectionMonitor::mouseDownOwnProcess{false};
std::atomic<long long> UIAutomationSelectionMonitor::lastUiaEventTime{0};
POINT UIAutomationSelectionMonitor::lastClickPt = {0, 0};
std::chrono::steady_clock::time_point UIAutomationSelectionMonitor::lastClickTime = std::chrono::steady_clock::now();
std::atomic<uint64_t> UIAutomationSelectionMonitor::capture_gen{0};
std::atomic<long long> UIAutomationSelectionMonitor::lastSelectGestureMs{0};
std::atomic<long long> UIAutomationSelectionMonitor::lastTypingMs{0};
std::atomic<uint64_t> UIAutomationSelectionMonitor::typingSeq{0};
std::atomic<bool> UIAutomationSelectionMonitor::leftButtonDown{false};

long long UIAutomationSelectionMonitor::nowMs() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now().time_since_epoch()).count();
}

// A selection event is trusted only if the user made a selection gesture
// recently and is not mid-typing. Without this, background UI repaints and
// caret movement both look identical to a real selection.
bool UIAutomationSelectionMonitor::isUserSelectionGesture() {
    if (inputGateDisabled) return true;

    if (leftButtonDown.load()) {
        if (debugEnabled) std::cout << "[GATE] REJECT: drag still in progress" << std::endl;
        return false;
    }

    const long long now = nowMs();
    const long long gestureAge = now - lastSelectGestureMs.load();
    if (lastSelectGestureMs.load() == 0 || gestureAge > USER_GESTURE_WINDOW_MS) {
        if (debugEnabled) std::cout << "[GATE] REJECT: no selection gesture within " << USER_GESTURE_WINDOW_MS << "ms (age=" << gestureAge << ")" << std::endl;
        return false;
    }

    const long long typingAge = now - lastTypingMs.load();
    if (lastTypingMs.load() != 0 && typingAge < TYPING_QUIET_MS && typingAge < gestureAge) {
        if (debugEnabled) std::cout << "[GATE] REJECT: user is typing (typingAge=" << typingAge << ")" << std::endl;
        return false;
    }

    return true;
}

// Implementation of the monitor loop
void UIAutomationSelectionMonitor::monitorLoop() {
    if (debugEnabled) std::cout << "[UIA] THREAD: Starting dedicated UIA monitor thread..." << std::endl;

    lastUiaEventTime.store(0);

    bool comInitialized = false;
    bool handlersRegistered = false;
    CComPtr<IUIAutomationElement> pDesktopElement;
    CComPtr<IUIAutomationEventHandler> pEventHandler;

    auto cleanupMonitorResources = [&]() {
        if (hMouseHook) {
            UnhookWindowsHookEx(hMouseHook);
            hMouseHook = nullptr;
        }
        if (hKeyboardHook) {
            UnhookWindowsHookEx(hKeyboardHook);
            hKeyboardHook = nullptr;
        }
        if (handlersRegistered && pAutomation && pDesktopElement && pEventHandler) {
            pAutomation->RemoveAutomationEventHandler(
                UIA_Text_TextSelectionChangedEventId, pDesktopElement, pEventHandler);
            handlersRegistered = false;
        }
        {
            std::lock_guard<std::mutex> lock(eventTarget->mutex);
            pEventHandler.Release();
            pDesktopElement.Release();
            pAutomation.Release();
        }
        if (comInitialized) {
            CoUninitialize();
            comInitialized = false;
        }
    };

    struct MonitorLoopGuard {
        std::function<void()> cleanup;
        ~MonitorLoopGuard() { if (cleanup) cleanup(); }
    } guard{cleanupMonitorResources};
    
    HRESULT hr = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    if (FAILED(hr)) {
        std::cerr << "[UIA] THREAD: Failed to initialize COM. HRESULT: " << hr << std::endl;
        return;
    }
    comInitialized = true;
    
    monitor_thread_id = GetCurrentThreadId();
    MSG initialMessage;
    PeekMessage(&initialMessage, nullptr, WM_USER, WM_USER, PM_NOREMOVE);
    if (debugEnabled) std::cout << "[UIA] THREAD: COM initialized, thread ID: " << monitor_thread_id.load() << std::endl;
    
    hr = CoCreateInstance(__uuidof(CUIAutomation), NULL, CLSCTX_INPROC_SERVER, __uuidof(IUIAutomation), (void**)&pAutomation);
    if (FAILED(hr) || !pAutomation) {
        std::cerr << "[UIA] THREAD: Failed to create UIA object. HRESULT: " << hr << std::endl;
        return;
    }
    if (debugEnabled) std::cout << "[UIA] THREAD: UIA object created successfully" << std::endl;

    hr = pAutomation->GetRootElement(&pDesktopElement);
    if (FAILED(hr) || !pDesktopElement) {
        std::cerr << "[UIA] THREAD: Failed to get root element. HRESULT: " << hr << std::endl;
        return;
    }
    if (debugEnabled) std::cout << "[UIA] THREAD: Desktop element obtained successfully" << std::endl;

    pEventHandler.Attach(new UIAutomationEventHandler(eventTarget));
    if (debugEnabled) std::cout << "[UIA] THREAD: Registering TextSelectionChanged event handler..." << std::endl;
    HRESULT hrSel = pAutomation->AddAutomationEventHandler(
        UIA_Text_TextSelectionChangedEventId,
        pDesktopElement,
        TreeScope_Subtree,
        nullptr,
        pEventHandler
    );

    if (SUCCEEDED(hrSel)) {
        handlersRegistered = true;
        if (debugEnabled) std::cout << "[UIA] THREAD: Event handler registered. Waiting for events..." << std::endl;
    } else {
        std::cerr << "[UIA] THREAD: Failed to register TextSelectionChanged handler. HRESULT: " << hrSel << std::endl;
    }

    if (debugEnabled) std::cout << "[UIA] THREAD: Installing input hooks and entering message loop..." << std::endl;
    
    hMouseHook = SetWindowsHookEx(WH_MOUSE_LL, LowLevelMouseProc, GetModuleHandle(nullptr), 0);
    if (!hMouseHook) {
        std::cerr << "[UIA] THREAD: Failed to install low-level mouse hook." << std::endl;
    }

    hKeyboardHook = SetWindowsHookEx(WH_KEYBOARD_LL, LowLevelKeyboardProc, GetModuleHandle(nullptr), 0);
    if (!hKeyboardHook) {
        std::cerr << "[UIA] THREAD: Failed to install low-level keyboard hook." << std::endl;
    }

    MSG msg;
    while (running.load() && GetMessage(&msg, NULL, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessage(&msg);
    }

    if (debugEnabled) std::cout << "[UIA] THREAD: Message loop exited. Cleaning up..." << std::endl;
}

void UIAutomationSelectionMonitor::handleSelectionChanged(IUIAutomationElement* sender) {
    if (!sender) return;

    const bool ownProcess = isFromCurrentProcess(sender);
    if (ownProcess) {
        // Phevere's own windows handle selections directly in DOM; never leak them as
        // external UIA selection events or arm Ctrl+C fallback over our own windows.
        lastUiaEventTime.store(nowMs());
        return;
    }

    if (!isUserSelectionGesture()) {
        return;
    }

    std::string selectedText = getSelectedTextFromElement(sender);
    if (selectedText.empty()) {
        selectedText = getSelectedTextFromFocusedOrPoint();
    }
    int selX = 0, selY = 0;
    if (!getSelectionCenter(sender, selX, selY)) {
        POINT pt; GetCursorPos(&pt); selX = pt.x; selY = pt.y;
    }

    if (!selectedText.empty()) {
        // Stamp only a *successful* capture (same idea as macOS last_ax_ok_ms).
        // Chromium chat panels fire TextSelectionChanged with an empty TextPattern;
        // stamping those used to abort the drag Ctrl+C fallback within 150ms.
        lastUiaEventTime.store(nowMs());
        updatePendingSelection(selectedText, selX, selY);
    } else if (debugEnabled) {
        std::cout << "[UIA] Empty TextPattern; leaving Ctrl+C fallback available" << std::endl;
    }
}

void UIAutomationSelectionMonitor::updatePendingSelection(const std::string& newSelection, int x, int y) {
    {
        std::lock_guard<std::mutex> lock(drag_mutex);
        const long long now = nowMs();
        if (pending_drag_ms != 0 && now - pending_drag_ms <= USER_GESTURE_WINDOW_MS) {
            captured_drag_rect = pending_drag_rect;
            captured_drag_hwnd = pending_drag_hwnd;
            captured_drag_text = newSelection;
            captured_drag_ms = now;
        }
    }
    std::lock_guard<std::mutex> lock(debounce_mutex);
    if (!running.load()) return;
    // After a word has already been emitted, a distinct correction should not wait
    // another full debounce. Prefix growth of 1–2 chars (drag / typing) still resets.
    const bool replacingSettled =
        pending_selection.empty() &&
        !last_selection.empty() &&
        newSelection != last_selection &&
        !looksLikeTypingGrowth(last_selection, newSelection);
    pending_selection = newSelection;
    pending_x = x;
    pending_y = y;
    if (replacingSettled) {
        last_selection_time = std::chrono::steady_clock::now()
            - std::chrono::milliseconds(DEBOUNCE_DELAY_MS);
    } else {
        last_selection_time = std::chrono::steady_clock::now();
    }
}

bool UIAutomationSelectionMonitor::looksLikeTypingGrowth(const std::string& a, const std::string& b) {
    if (a.empty() || b.empty() || b.size() < a.size()) return false;
    const size_t extra = b.size() - a.size();
    if (extra == 0 || extra > 2) return false;
    return b.compare(0, a.size(), a) == 0;
}

void UIAutomationSelectionMonitor::debounceLoop() {
    if (debugEnabled) std::cout << "[UIA] DEBOUNCE: Starting debounce thread..." << std::endl;
    
    while (debounce_running.load()) {
        std::this_thread::sleep_for(std::chrono::milliseconds(50));

        std::string text;
        int x = 0, y = 0;
        {
            std::lock_guard<std::mutex> lock(debounce_mutex);
            if (pending_selection.empty()) continue;
            auto now = std::chrono::steady_clock::now();
            auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(now - last_selection_time);
            if (elapsed.count() < DEBOUNCE_DELAY_MS) continue;
            last_selection = pending_selection;
            text = pending_selection;
            x = pending_x;
            y = pending_y;
            pending_selection.clear();
        }

        if (debugEnabled) std::cout << "[UIA] DEBOUNCE: Selection settled: \"" << text << "\"" << std::endl;
        if (callback) {
            callback(text, x, y);
        }
    }
    
    if (debugEnabled) std::cout << "[UIA] DEBOUNCE: Debounce thread stopped." << std::endl;
}

static std::string bstrToUtf8(BSTR bstr) {
    if (!bstr) return "";
    int len = SysStringLen(bstr);
    if (len == 0) return "";
    
    std::wstring_view wsv(bstr, len);
    int size_needed = WideCharToMultiByte(CP_UTF8, 0, &wsv[0], (int)wsv.size(), NULL, 0, NULL, NULL);
    if (size_needed <= 0) return "";
    
    std::string result(size_needed, 0);
    WideCharToMultiByte(CP_UTF8, 0, &wsv[0], (int)wsv.size(), &result[0], size_needed, NULL, NULL);
    return result;
}

// Only a real, non-degenerate TextPattern selection counts. ValuePattern and
// LegacyIAccessible return the whole control's text even when nothing is
// selected, which turns a bare caret click or a repainted status label into a
// "selection".
std::string UIAutomationSelectionMonitor::getTextPatternSelection(IUIAutomationElement* element) {
    if (!element) return "";

    CComPtr<IUIAutomationTextPattern> pTextPattern;
    if (FAILED(element->GetCurrentPattern(UIA_TextPatternId, (IUnknown**)&pTextPattern)) || !pTextPattern) {
        return "";
    }

    CComPtr<IUIAutomationTextRangeArray> pSelection;
    if (FAILED(pTextPattern->GetSelection(&pSelection)) || !pSelection) return "";

    int len = 0;
    pSelection->get_Length(&len);
    if (len <= 0) return "";

    CComPtr<IUIAutomationTextRange> pRange;
    pSelection->GetElement(0, &pRange);
    if (!pRange) return "";

    BSTR bstr = nullptr;
    pRange->GetText(-1, &bstr);
    std::string res;
    if (bstr) {
        if (SysStringLen(bstr) > 0) res = bstrToUtf8(bstr);
        SysFreeString(bstr);
    }

    // A degenerate range (caret with no selection) yields empty/whitespace text.
    if (res.find_first_not_of(" \t\r\n\f\v") == std::string::npos) return "";
    if (res.size() > MAX_SELECTION_BYTES) {
        if (debugEnabled) std::cout << "[UIA] IGNORE: selection too large (" << res.size() << " bytes)" << std::endl;
        return "";
    }

    return res;
}

std::string UIAutomationSelectionMonitor::getSelectedTextFromElement(IUIAutomationElement* element) {
    return getSelectedTextFromElement(element, pAutomation);
}

std::string UIAutomationSelectionMonitor::getSelectedTextFromElement(IUIAutomationElement* element, IUIAutomation* uia) {
    if (!element) return "";

    CComPtr<IUIAutomationTextPattern> pTextPattern;
    HRESULT hr = element->GetCurrentPattern(UIA_TextPatternId, (IUnknown**)&pTextPattern);
    if (SUCCEEDED(hr) && pTextPattern) {
        // Element already exposes TextPattern. Empty GetSelection means a caret,
        // not "look further up" — that was a status-bar false-positive source.
        return getTextPatternSelection(element);
    }

    CComPtr<IUIAutomationElement> withText = findAncestorWithTextPattern(element, uia);
    if (!withText) return "";
    return getTextPatternSelection(withText);
}

bool UIAutomationSelectionMonitor::isFromCurrentProcess(IUIAutomationElement* element) {
    if (!element) return false;
    VARIANT v; VariantInit(&v);
    HRESULT hr = element->GetCurrentPropertyValue(UIA_ProcessIdPropertyId, &v);
    if (FAILED(hr)) { VariantClear(&v); return false; }
    bool isCurrent = false;
    if (v.vt == VT_I4 || v.vt == VT_INT) {
        DWORD pid = (v.vt == VT_I4) ? (DWORD)v.lVal : (DWORD)v.intVal;
        isCurrent = (pid == GetCurrentProcessId());
    }
    VariantClear(&v);
    return isCurrent;
}

std::string UIAutomationSelectionMonitor::getSelectedTextFromFocusedOrPoint() {
    return getSelectedTextFromFocusedOrPoint(pAutomation);
}

std::string UIAutomationSelectionMonitor::getSelectedTextFromFocusedOrPoint(IUIAutomation* uia) {
    if (!uia) return "";

    CComPtr<IUIAutomationElement> focused;
    if (SUCCEEDED(uia->GetFocusedElement(&focused)) && focused) {
        std::string text = getSelectedTextFromElement(focused, uia);
        if (!text.empty()) return text;
    }

    POINT pt; GetCursorPos(&pt);
    CComPtr<IUIAutomationElement> atPoint;
    if (SUCCEEDED(uia->ElementFromPoint(pt, &atPoint)) && atPoint) {
        std::string text = getSelectedTextFromElement(atPoint, uia);
        if (!text.empty()) return text;
    }

    return "";
}

CComPtr<IUIAutomationElement> UIAutomationSelectionMonitor::findAncestorWithTextPattern(IUIAutomationElement* start) {
    return findAncestorWithTextPattern(start, pAutomation);
}

CComPtr<IUIAutomationElement> UIAutomationSelectionMonitor::findAncestorWithTextPattern(IUIAutomationElement* start, IUIAutomation* uia) {
    if (!start || !uia) return nullptr;
    CComPtr<IUIAutomationTreeWalker> walker;
    if (FAILED(uia->get_ControlViewWalker(&walker)) || !walker) return nullptr;

    CComPtr<IUIAutomationElement> current = start;
    for (int i = 0; i < 5 && current; ++i) {
        VARIANT v;
        VariantInit(&v);
        if (SUCCEEDED(current->GetCurrentPropertyValue(UIA_IsTextPatternAvailablePropertyId, &v))) {
            if (v.vt == VT_BOOL && v.boolVal == VARIANT_TRUE) {
                VariantClear(&v);
                return current;
            }
        }
        VariantClear(&v);
        CComPtr<IUIAutomationElement> parent;
        if (FAILED(walker->GetParentElement(current, &parent)) || !parent) break;
        current = parent;
    }
    return nullptr;
}

bool UIAutomationSelectionMonitor::getSelectionCenter(IUIAutomationElement* element, int& outX, int& outY) {
    outX = 0; outY = 0;
    if (!element) return false;

    CComPtr<IUIAutomationTextPattern> pTextPattern;
    HRESULT hr = element->GetCurrentPattern(UIA_TextPatternId, (IUnknown**)&pTextPattern);
    if (FAILED(hr) || !pTextPattern) return false;

    CComPtr<IUIAutomationTextRangeArray> pSelection;
    hr = pTextPattern->GetSelection(&pSelection);
    if (FAILED(hr) || !pSelection) return false;

    int selectionLength = 0;
    pSelection->get_Length(&selectionLength);
    if (selectionLength == 0) return false;

    CComPtr<IUIAutomationTextRange> pRange;
    pSelection->GetElement(0, &pRange);
    if (!pRange) return false;

    SAFEARRAY* rects = nullptr;
    hr = pRange->GetBoundingRectangles(&rects);
    if (FAILED(hr) || !rects) return false;

    LONG lBound = 0, uBound = -1;
    SafeArrayGetLBound(rects, 1, &lBound);
    SafeArrayGetUBound(rects, 1, &uBound);
    LONG count = (uBound >= lBound) ? (uBound - lBound + 1) : 0;
    if (count < 4) {
        SafeArrayDestroy(rects);
        return false;
    }

    double* data = nullptr;
    hr = SafeArrayAccessData(rects, (void**)&data);
    if (FAILED(hr) || !data) {
        SafeArrayDestroy(rects);
        return false;
    }

    double sumX = 0.0, sumY = 0.0; int rectCount = 0;
    double minLeft = 1e12, minTop = 1e12;
    for (LONG i = 0; i + 3 < count; i += 4) {
        double left = data[i];
        double top = data[i+1];
        double width = data[i+2];
        double height = data[i+3];
        if (width <= 0 || height <= 0) continue;
        sumX += (left + width / 2.0);
        sumY += (top + height / 2.0);
        rectCount++;
        if (left < minLeft) minLeft = left;
        if (top < minTop) minTop = top;
    }

    SafeArrayUnaccessData(rects);
    SafeArrayDestroy(rects);

    if (rectCount == 0) return false;

    outX = static_cast<int>(minLeft);
    outY = static_cast<int>(minTop);
    return true;
}

bool UIAutomationSelectionMonitor::elementIsPassword(IUIAutomationElement* element) {
    if (!element) return false;
    VARIANT v;
    VariantInit(&v);
    const bool yes =
        SUCCEEDED(element->GetCurrentPropertyValue(UIA_IsPasswordPropertyId, &v)) &&
        v.vt == VT_BOOL && v.boolVal == VARIANT_TRUE;
    VariantClear(&v);
    return yes;
}

bool UIAutomationSelectionMonitor::isPasswordChain(IUIAutomationElement* start, IUIAutomation* uia) {
    if (!start) return false;
    if (elementIsPassword(start)) return true;
    if (!uia) return false;
    CComPtr<IUIAutomationTreeWalker> walker;
    if (FAILED(uia->get_ControlViewWalker(&walker)) || !walker) return false;
    CComPtr<IUIAutomationElement> current = start;
    for (int i = 0; i < 8 && current; ++i) {
        if (elementIsPassword(current)) return true;
        CComPtr<IUIAutomationElement> parent;
        if (FAILED(walker->GetParentElement(current, &parent)) || !parent) break;
        current = parent;
    }
    return false;
}

bool UIAutomationSelectionMonitor::elementTooLargeForScan(IUIAutomationElement* element) {
    if (!element) return true;
    VARIANT v;
    VariantInit(&v);
    if (FAILED(element->GetCurrentPropertyValue(UIA_BoundingRectanglePropertyId, &v))) {
        VariantClear(&v);
        return false;
    }
    bool tooBig = false;
    if (v.vt == (VT_R8 | VT_ARRAY) && v.parray) {
        double* data = nullptr;
        if (SUCCEEDED(SafeArrayAccessData(v.parray, reinterpret_cast<void**>(&data))) && data) {
            LONG lb = 0, ub = -1;
            SafeArrayGetLBound(v.parray, 1, &lb);
            SafeArrayGetUBound(v.parray, 1, &ub);
            if ((ub - lb + 1) >= 4) {
                const double w = data[2];
                const double h = data[3];
                tooBig = (w * h > 1920.0 * 1200.0);
            }
            SafeArrayUnaccessData(v.parray);
        }
    }
    VariantClear(&v);
    return tooBig;
}

void UIAutomationSelectionMonitor::pokeChromiumUia(POINT pt) {
    HWND hwnd = WindowFromPoint(pt);
    if (!hwnd) return;

    HWND root = GetAncestor(hwnd, GA_ROOT);
    auto pokeOne = [](HWND h) {
        if (!h) return;
        DWORD_PTR ignored = 0;
        SendMessageTimeoutW(h, WM_GETOBJECT, 0, static_cast<LPARAM>(UiaRootObjectId),
                            SMTO_ABORTIFHUNG, 40, &ignored);
        SendMessageTimeoutW(h, WM_GETOBJECT, 0, static_cast<LPARAM>(OBJID_CLIENT),
                            SMTO_ABORTIFHUNG, 40, &ignored);
    };
    pokeOne(hwnd);
    if (root && root != hwnd) pokeOne(root);
}

std::string UIAutomationSelectionMonitor::findDocumentOrTextPatternSelection(
    IUIAutomation* uia, IUIAutomationElement* start) {
    if (!uia || !start) return "";

    VARIANT vtDoc;
    VariantInit(&vtDoc);
    vtDoc.vt = VT_I4;
    vtDoc.lVal = UIA_DocumentControlTypeId;
    CComPtr<IUIAutomationCondition> docCond;
    if (SUCCEEDED(uia->CreatePropertyCondition(UIA_ControlTypePropertyId, vtDoc, &docCond)) && docCond) {
        CComPtr<IUIAutomationElement> doc;
        if (SUCCEEDED(start->FindFirst(TreeScope_Descendants, docCond, &doc)) && doc) {
            std::string text = getTextPatternSelection(doc);
            if (!text.empty()) {
                VariantClear(&vtDoc);
                return text;
            }
        }
    }
    VariantClear(&vtDoc);

    VARIANT vtTrue;
    VariantInit(&vtTrue);
    vtTrue.vt = VT_BOOL;
    vtTrue.boolVal = VARIANT_TRUE;
    CComPtr<IUIAutomationCondition> textCond;
    if (SUCCEEDED(uia->CreatePropertyCondition(UIA_IsTextPatternAvailablePropertyId, vtTrue, &textCond)) &&
        textCond) {
        CComPtr<IUIAutomationElement> withText;
        if (SUCCEEDED(start->FindFirst(TreeScope_Descendants, textCond, &withText)) && withText) {
            std::string text = getTextPatternSelection(withText);
            VariantClear(&vtTrue);
            return text;
        }
    }
    VariantClear(&vtTrue);
    return "";
}

void UIAutomationSelectionMonitor::runCaptureChain(int x, int y, uint64_t gen) {
    auto stillCurrent = [&]() {
        return instance == this && running.load() && capture_gen.load() == gen;
    };

    POINT pt{x, y};
    HWND hwnd = WindowFromPoint(pt);
    DWORD pid = 0;
    if (hwnd) GetWindowThreadProcessId(hwnd, &pid);
    const bool ownProcess = pid == GetCurrentProcessId();
    if (ownProcess) {
        // Phevere's own windows handle selections directly in DOM; never poke UIA or leak
        // in-app selections onto the external selection channel.
        return;
    }
    bool terminal = isTerminalWindow(hwnd);

    const HRESULT ci = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    const bool uninit = (ci == S_OK);
    if (FAILED(ci) && ci != S_FALSE) {
        if (!ownProcess) {
            if (debugEnabled) std::cout << "[UIA] chain: COM init failed, going to the copy fallback" << std::endl;
            triggerSyntheticCopyFallback(x, y, gen, terminal);
        }
        return;
    }

    bool goStep5 = false;
    {
        CComPtr<IUIAutomation> uia;
        const HRESULT created = CoCreateInstance(
            CLSID_CUIAutomation, nullptr, CLSCTX_INPROC_SERVER,
            IID_IUIAutomation, reinterpret_cast<void**>(&uia));
        if (FAILED(created) || !uia) {
            if (debugEnabled) std::cout << "[UIA] chain: CUIAutomation failed, going to Ctrl+C" << std::endl;
            goStep5 = !ownProcess;
        } else {
            CComPtr<IUIAutomationElement> focused;
            uia->GetFocusedElement(&focused);
            if (focused && isFromCurrentProcess(focused)) {
                if (debugEnabled) std::cout << "[UIA] chain skip: focused element is own process" << std::endl;
            } else if (focused && isPasswordChain(focused, uia)) {
                if (debugEnabled) std::cout << "[UIA] chain skip: password field" << std::endl;
            } else {
                // 1. TextPattern (AXSelectedText analog)
                std::string text = getSelectedTextFromFocusedOrPoint(uia);
                if (!text.empty()) {
                    if (debugEnabled) std::cout << "[UIA] step1 TextPattern hit" << std::endl;
                    lastUiaEventTime.store(nowMs());
                    updatePendingSelection(text, x, y);
                } else {
                    if (debugEnabled) {
                        std::cout << "[UIA] step1 TextPattern empty; capture chain 2→5" << std::endl;
                    }

                    // 2. Force Chromium to build a UIA tree, then retry. Not in Phevere's own
                    // windows: that would switch on the main window's accessibility tree for the
                    // rest of the session, and every repaint of the word list then pays for it.
                    if (!ownProcess) pokeChromiumUia(pt);
                    std::this_thread::sleep_for(std::chrono::milliseconds(kUiaEnableSettleMs));
                    if (stillCurrent()) {
                        text = getSelectedTextFromFocusedOrPoint(uia);
                        if (text.empty() && hwnd) {
                            CComPtr<IUIAutomationElement> fromHwnd;
                            if (SUCCEEDED(uia->ElementFromHandle(hwnd, &fromHwnd)) && fromHwnd) {
                                text = getSelectedTextFromElement(fromHwnd, uia);
                            }
                        }
                        if (text.empty()) {
                            CComPtr<IUIAutomationElement> atPoint;
                            if (SUCCEEDED(uia->ElementFromPoint(pt, &atPoint)) && atPoint &&
                                !elementTooLargeForScan(atPoint)) {
                                text = findDocumentOrTextPatternSelection(uia, atPoint);
                            }
                        }
                        if (!text.empty()) {
                            if (debugEnabled) {
                                std::cout << "[UIA] step2 after WM_GETOBJECT poke" << std::endl;
                            }
                            lastUiaEventTime.store(nowMs());
                            updatePendingSelection(text, x, y);
                        } else {
                            // 3. No Apple Events analog. macOS only uses AppleScript
                            //    for Safari/Chrome-family, not Cursor / VS Code.
                            if (debugEnabled) {
                                std::cout << "[UIA] step3 skipped (no Apple Events analog on Windows)"
                                          << std::endl;
                            }
                            CComPtr<IUIAutomationElement> focusedAgain;
                            uia->GetFocusedElement(&focusedAgain);
                            if (focusedAgain && isPasswordChain(focusedAgain, uia)) {
                                if (debugEnabled) {
                                    std::cout << "[UIA] step5 skip: password field" << std::endl;
                                }
                            } else if (ownProcess || (focusedAgain && isFromCurrentProcess(focusedAgain))) {
                                if (debugEnabled) {
                                    std::cout << "[UIA] step5 skip: own process (no Ctrl+C)" << std::endl;
                                }
                            } else {
                                // xterm.js terminals (VS Code, Cursor, Tabby, Hyper)
                                // live in ordinary Chromium windows; their focused
                                // element gives them away.
                                if (!terminal && focusedAgain && isXtermElement(focusedAgain, uia)) terminal = true;
                                goStep5 = true;
                            }
                        }
                    }
                }
            }
        }
    }

    if (uninit) CoUninitialize();

    if (goStep5 && stillCurrent() && !ownProcess) {
        if (debugEnabled) std::cout << (terminal ? "[UIA] step5 silent Ctrl+Insert (terminal)" : "[UIA] step5 silent Ctrl+C") << std::endl;
        triggerSyntheticCopyFallback(x, y, gen, terminal);
    }
}

// Top-level window classes of native terminals.
bool UIAutomationSelectionMonitor::isTerminalWindow(HWND hwnd) {
    if (!hwnd) return false;
    HWND root = GetAncestor(hwnd, GA_ROOT);
    if (!root) root = hwnd;
    wchar_t cls[128] = {0};
    if (!GetClassNameW(root, cls, 128)) return false;
    static const wchar_t* kTerminalClasses[] = {
        L"ConsoleWindowClass",               // conhost
        L"CASCADIA_HOSTING_WINDOW_CLASS",    // Windows Terminal
        L"PseudoConsoleWindow",
        L"mintty",                           // Git Bash, MSYS2, Cygwin
        L"PuTTY",
        L"VirtualConsoleClass",              // ConEmu, Cmder
        L"org.wezfurlong.wezterm",
    };
    for (const wchar_t* c : kTerminalClasses) {
        if (_wcsicmp(cls, c) == 0) return true;
    }
    return false;
}

// The element or one of its close ancestors carries an xterm.js class
// (xterm-helper-textarea, xterm-screen, xterm). Chromium reports an HTML
// element's class attribute as its UIA ClassName.
bool UIAutomationSelectionMonitor::isXtermElement(IUIAutomationElement* element, IUIAutomation* uia) {
    if (!element || !uia) return false;
    CComPtr<IUIAutomationTreeWalker> walker;
    uia->get_ControlViewWalker(&walker);
    CComPtr<IUIAutomationElement> cur = element;
    for (int i = 0; i < 4 && cur; i++) {
        CComBSTR cls;
        if (SUCCEEDED(cur->get_CurrentClassName(&cls)) && cls && wcsstr(cls, L"xterm")) return true;
        if (!walker) break;
        CComPtr<IUIAutomationElement> parent;
        if (FAILED(walker->GetParentElement(cur, &parent))) break;
        cur = parent;
    }
    return false;
}

void UIAutomationSelectionMonitor::triggerSyntheticCopyFallback(int x, int y, uint64_t gen, bool terminal) {
    if (capture_gen.load() != gen) return;

    auto elapsedSinceUia = nowMs() - lastUiaEventTime.load();
    // Only skip Ctrl+C when UIA already returned real text (not an empty Chromium event).
    if (elapsedSinceUia < 150) {
        if (debugEnabled) std::cout << "[FALLBACK] UIA already captured this selection. Aborting fallback." << std::endl;
        return;
    }

    if (debugEnabled) std::cout << (terminal ? "[FALLBACK] SendInput Ctrl+Insert" : "[FALLBACK] SendInput Ctrl+C") << std::endl;

    const DWORD clipboardSeqBefore = GetClipboardSequenceNumber();

    std::wstring backupText;
    if (OpenClipboard(nullptr)) {
        HANDLE hData = GetClipboardData(CF_UNICODETEXT);
        if (hData) {
            wchar_t* pszText = static_cast<wchar_t*>(GlobalLock(hData));
            if (pszText) {
                backupText = pszText;
                GlobalUnlock(hData);
            }
        }
        CloseClipboard();
    }

    auto fillKeyEvent = [](INPUT& input, WORD vk, DWORD flags) {
        input.type = INPUT_KEYBOARD;
        input.ki.wVk = vk;
        input.ki.wScan = static_cast<WORD>(MapVirtualKey(vk, MAPVK_VK_TO_VSC));
        input.ki.dwFlags = flags;
    };
    // Insert is an extended key; without the flag it reads as numpad 0.
    const WORD copyKey = terminal ? static_cast<WORD>(VK_INSERT) : static_cast<WORD>('C');
    const DWORD extended = terminal ? KEYEVENTF_EXTENDEDKEY : 0;
    INPUT inputs[4] = {};
    fillKeyEvent(inputs[0], VK_CONTROL, 0);
    fillKeyEvent(inputs[1], copyKey, extended);
    fillKeyEvent(inputs[2], copyKey, extended | KEYEVENTF_KEYUP);
    fillKeyEvent(inputs[3], VK_CONTROL, KEYEVENTF_KEYUP);

    SendInput(4, inputs, sizeof(INPUT));

    std::this_thread::sleep_for(std::chrono::milliseconds(kClipboardPasteWaitMs));

    // If the clipboard never changed, the Ctrl+C hit something with no
    // selection (a scrollbar drag, a slider, an empty canvas). Reading it
    // anyway would resurface whatever the user copied earlier.
    if (GetClipboardSequenceNumber() == clipboardSeqBefore) {
        if (debugEnabled) std::cout << "[FALLBACK] Clipboard unchanged; no selection to capture." << std::endl;
        return;
    }

    std::string capturedText = "";
    if (OpenClipboard(nullptr)) {
        HANDLE hData = GetClipboardData(CF_UNICODETEXT);
        if (hData) {
            wchar_t* pszText = static_cast<wchar_t*>(GlobalLock(hData));
            if (pszText && wcslen(pszText) > 0) {
                std::wstring_view wsv(pszText);
                int size_needed = WideCharToMultiByte(CP_UTF8, 0, &wsv[0], (int)wsv.size(), NULL, 0, NULL, NULL);
                if (size_needed > 0) {
                    capturedText.resize(size_needed, 0);
                    WideCharToMultiByte(CP_UTF8, 0, &wsv[0], (int)wsv.size(), &capturedText[0], size_needed, NULL, NULL);
                }
                GlobalUnlock(hData);
            }
        }
        CloseClipboard();
    }

    if (OpenClipboard(nullptr)) {
        EmptyClipboard();
        if (!backupText.empty()) {
            size_t sizeInBytes = (backupText.size() + 1) * sizeof(wchar_t);
            HGLOBAL hGlobal = GlobalAlloc(GMEM_MOVEABLE, sizeInBytes);
            if (hGlobal) {
                void* locked = GlobalLock(hGlobal);
                if (locked) {
                    memcpy(locked, backupText.c_str(), sizeInBytes);
                    GlobalUnlock(hGlobal);
                    SetClipboardData(CF_UNICODETEXT, hGlobal);
                } else {
                    GlobalFree(hGlobal);
                }
            }
        }
        CloseClipboard();
    }

    if (!capturedText.empty() && capturedText.size() <= MAX_SELECTION_BYTES) {
        if (debugEnabled) std::cout << "[FALLBACK] Captured text: \"" << capturedText << "\"" << std::endl;
        updatePendingSelection(capturedText, x, y);
    }
}

LRESULT CALLBACK UIAutomationSelectionMonitor::LowLevelMouseProc(int nCode, WPARAM wParam, LPARAM lParam) {
    if (nCode == HC_ACTION && instance) {
        MSLLHOOKSTRUCT* pMouseStruct = reinterpret_cast<MSLLHOOKSTRUCT*>(lParam);

        if (wParam == WM_LBUTTONDOWN) {
            mouseDownPt = pMouseStruct->pt;
            leftButtonDown.store(true);
            HWND downHwnd = WindowFromPoint(pMouseStruct->pt);
            DWORD downPid = 0;
            if (downHwnd) GetWindowThreadProcessId(downHwnd, &downPid);
            const bool ownDown = (downPid == GetCurrentProcessId());
            mouseDownOwnProcess.store(ownDown);
            if (!ownDown) {
                instance->cancelPendingCaptureAndDrag();
            }
        } 
        else if (wParam == WM_LBUTTONUP) {
            leftButtonDown.store(false);
            const bool startedInOwn = mouseDownOwnProcess.exchange(false);

            int dx = std::abs(pMouseStruct->pt.x - mouseDownPt.x);
            int dy = std::abs(pMouseStruct->pt.y - mouseDownPt.y);

            auto now = std::chrono::steady_clock::now();
            auto elapsedClickMs = std::chrono::duration_cast<std::chrono::milliseconds>(now - lastClickTime).count();
            int clickDx = std::abs(pMouseStruct->pt.x - lastClickPt.x);
            int clickDy = std::abs(pMouseStruct->pt.y - lastClickPt.y);

            bool isDoubleClick = (elapsedClickMs <= GetDoubleClickTime()) && (clickDx <= 5 && clickDy <= 5);

            lastClickTime = now;
            lastClickPt = pMouseStruct->pt;

            if (dx > 15 || dy > 15 || isDoubleClick) {
                HWND upHwnd = WindowFromPoint(pMouseStruct->pt);
                DWORD upPid = 0;
                if (upHwnd) GetWindowThreadProcessId(upHwnd, &upPid);
                if (startedInOwn || upPid == GetCurrentProcessId()) {
                    return CallNextHookEx(nullptr, nCode, wParam, lParam);
                }

                // A drag or multi-click is the only mouse gesture that selects text.
                // A plain click just moves the caret and must not arm the monitor.
                const long long gestureNow = nowMs();
                lastSelectGestureMs.store(gestureNow);

                int dropX = pMouseStruct->pt.x;
                int dropY = pMouseStruct->pt.y;
                HWND rootHwnd = upHwnd ? GetAncestor(upHwnd, GA_ROOT) : nullptr;
                {
                    std::lock_guard<std::mutex> lock(instance->drag_mutex);
                    const int pad = isDoubleClick ? 18 : 8;
                    instance->pending_drag_rect.left = (mouseDownPt.x < dropX ? mouseDownPt.x : dropX) - pad;
                    instance->pending_drag_rect.right = (mouseDownPt.x > dropX ? mouseDownPt.x : dropX) + pad;
                    instance->pending_drag_rect.top = (mouseDownPt.y < dropY ? mouseDownPt.y : dropY) - pad;
                    instance->pending_drag_rect.bottom = (mouseDownPt.y > dropY ? mouseDownPt.y : dropY) + pad;
                    instance->pending_drag_hwnd = rootHwnd;
                    instance->pending_drag_ms = gestureNow;
                }
                const uint64_t gen = capture_gen.fetch_add(1) + 1;

                {
                    std::lock_guard<std::mutex> lock(instance->capture_mutex);
                    instance->capture_x = dropX;
                    instance->capture_y = dropY;
                    instance->pending_capture_gen = gen;
                    instance->capture_pending = true;
                    instance->capture_in_flight.store(true);
                }
                instance->capture_ready.notify_one();
            }
        }
    }
    return CallNextHookEx(nullptr, nCode, wParam, lParam);
}

void UIAutomationSelectionMonitor::captureLoop() {
    std::unique_lock<std::mutex> lock(capture_mutex);
    while (running.load()) {
        capture_ready.wait(lock, [this] { return !running.load() || capture_pending; });
        if (!running.load()) {
            capture_in_flight.store(false);
            break;
        }
        const int x = capture_x;
        const int y = capture_y;
        const uint64_t gen = pending_capture_gen;
        capture_pending = false;
        if (capture_ready.wait_for(lock, std::chrono::milliseconds(kPostMouseUpSettleMs),
                [this, gen] { return !running.load() || capture_gen.load() != gen; })) {
            if (!capture_pending) capture_in_flight.store(false);
            continue;
        }
        lock.unlock();
        try {
            if (running.load() && capture_gen.load() == gen) runCaptureChain(x, y, gen);
        } catch (const std::exception& error) {
            std::cerr << "[UIA] Capture failed: " << error.what() << std::endl;
        }
        lock.lock();
        if (!capture_pending) capture_in_flight.store(false);
    }
    capture_in_flight.store(false);
}

// Classifies keystrokes so the monitor can tell "the user is selecting" from
// "the user is typing". Nothing is recorded about which keys were pressed.
LRESULT CALLBACK UIAutomationSelectionMonitor::LowLevelKeyboardProc(int nCode, WPARAM wParam, LPARAM lParam) {
    if (nCode == HC_ACTION && instance && (wParam == WM_KEYDOWN || wParam == WM_SYSKEYDOWN)) {
        KBDLLHOOKSTRUCT* pKey = reinterpret_cast<KBDLLHOOKSTRUCT*>(lParam);
        const DWORD vk = pKey->vkCode;

        const bool shiftDown = (GetAsyncKeyState(VK_SHIFT) & 0x8000) != 0;
        const bool ctrlDown = (GetAsyncKeyState(VK_CONTROL) & 0x8000) != 0;
        const bool altDown =
            (wParam == WM_SYSKEYDOWN) ||
            ((pKey->flags & LLKHF_ALTDOWN) != 0) ||
            ((GetAsyncKeyState(VK_MENU) & 0x8000) != 0);
        const bool winDown = ((GetAsyncKeyState(VK_LWIN) | GetAsyncKeyState(VK_RWIN)) & 0x8000) != 0;

        const bool isNavKey =
            vk == VK_LEFT || vk == VK_RIGHT || vk == VK_UP || vk == VK_DOWN ||
            vk == VK_HOME || vk == VK_END || vk == VK_PRIOR || vk == VK_NEXT;

        const bool isModifier =
            vk == VK_SHIFT || vk == VK_LSHIFT || vk == VK_RSHIFT ||
            vk == VK_CONTROL || vk == VK_LCONTROL || vk == VK_RCONTROL ||
            vk == VK_MENU || vk == VK_LMENU || vk == VK_RMENU ||
            vk == VK_LWIN || vk == VK_RWIN || vk == VK_CAPITAL;

        // Exclude function/media/dismiss keys (Esc closes Phevere pop-ups without editing text).
        const bool isNonEditingSpecial =
            (vk >= VK_F1 && vk <= VK_F24) ||
            (vk >= VK_BROWSER_BACK && vk <= VK_LAUNCH_APP2) ||
            vk == VK_ESCAPE || vk == VK_APPS ||
            vk == VK_SNAPSHOT || vk == VK_SCROLL || vk == VK_PAUSE || vk == VK_NUMLOCK || vk == VK_INSERT;

        const bool isCtrlEdit =
            ctrlDown && !altDown && !winDown &&
            (vk == 'V' || vk == 'X' || vk == 'Z' || vk == 'Y' || vk == VK_BACK || vk == VK_DELETE);

        if ((shiftDown && isNavKey) || (ctrlDown && !altDown && !winDown && vk == 'A')) {
            lastSelectGestureMs.store(nowMs());
        } else if ((!isModifier && !isNonEditingSpecial && !ctrlDown && !altDown && !winDown) || isCtrlEdit) {
            lastTypingMs.store(nowMs());
            typingSeq.fetch_add(1);
            // Plain typing, editing, or unmodified caret navigation replaces/collapses any selection;
            // cancel pending debounces & in-flight Ctrl+C capture immediately.
            instance->cancelPendingCaptureAndDrag();
        }
    }
    return CallNextHookEx(nullptr, nCode, wParam, lParam);
}

class UIAutomationSelectionMonitorWrapper : public Napi::ObjectWrap<UIAutomationSelectionMonitorWrapper> {
private:
    UIAutomationSelectionMonitor* monitor;
    Napi::ThreadSafeFunction callback_tsfn;
    bool callback_initialized = false;

public:
    static Napi::Object Init(Napi::Env env, Napi::Object exports) {
        Napi::Function func = DefineClass(env, "UIAutomationSelectionMonitor", {
            InstanceMethod("start", &UIAutomationSelectionMonitorWrapper::Start),
            InstanceMethod("stop", &UIAutomationSelectionMonitorWrapper::Stop),
            InstanceMethod("getCurrentSelection", &UIAutomationSelectionMonitorWrapper::GetCurrentSelection),
            InstanceMethod("setCallback", &UIAutomationSelectionMonitorWrapper::SetCallback),
            InstanceMethod("testFocusedElement", &UIAutomationSelectionMonitorWrapper::TestFocusedElement),
            InstanceMethod("getWordAtPoint", &UIAutomationSelectionMonitorWrapper::GetWordAtPoint),
            InstanceMethod("getTypingSeq", &UIAutomationSelectionMonitorWrapper::GetTypingSeq),
        });

        exports.Set("UIAutomationSelectionMonitor", func);
        // A screen reader (Narrator, NVDA, JAWS) sets this; tools that only crawl windows do not.
        exports.Set("isScreenReaderActive", Napi::Function::New(env, [](const Napi::CallbackInfo& info) {
            BOOL on = FALSE;
            SystemParametersInfoW(SPI_GETSCREENREADER, 0, &on, 0);
            return Napi::Boolean::New(info.Env(), on != FALSE);
        }));
        return exports;
    }

    UIAutomationSelectionMonitorWrapper(const Napi::CallbackInfo& info) 
        : Napi::ObjectWrap<UIAutomationSelectionMonitorWrapper>(info), monitor(nullptr) {
        monitor = new UIAutomationSelectionMonitor();
    }

    ~UIAutomationSelectionMonitorWrapper() {
        if (monitor) {
            delete monitor;
        }
        if (callback_initialized) callback_tsfn.Release();
    }

    Napi::Value Start(const Napi::CallbackInfo& info) {
        Napi::Env env = info.Env();
        if (!monitor) {
            Napi::Error::New(env, "Monitor not initialized").ThrowAsJavaScriptException();
            return env.Null();
        }

        bool result = monitor->start();
        return Napi::Boolean::New(env, result);
    }

    Napi::Value Stop(const Napi::CallbackInfo& info) {
        Napi::Env env = info.Env();
        if (!monitor) {
            return env.Null();
        }

        monitor->stop();
        return env.Null();
    }

    Napi::Value GetCurrentSelection(const Napi::CallbackInfo& info) {
        Napi::Env env = info.Env();
        if (!monitor) {
            return Napi::String::New(env, "");
        }

        std::string selection = monitor->get_current_selection();
        return Napi::String::New(env, selection);
    }

    Napi::Value SetCallback(const Napi::CallbackInfo& info) {
        Napi::Env env = info.Env();
        if (info.Length() < 1 || !info[0].IsFunction()) {
            Napi::Error::New(env, "Function expected").ThrowAsJavaScriptException();
            return env.Null();
        }

        Napi::Function callback = info[0].As<Napi::Function>();
        // Stop producers before replacing the callback they use.
        monitor->stop();
        if (callback_initialized) callback_tsfn.Release();
        callback_tsfn = Napi::ThreadSafeFunction::New(env, callback, "UIAutomationCallback", 32, 1);
        callback_initialized = true;

        monitor->set_callback([this](std::string text, int x, int y) {
            auto callback = [text, x, y](Napi::Env env, Napi::Function jsCallback) {
                jsCallback.Call({
                    Napi::String::New(env, text),
                    Napi::Number::New(env, x),
                    Napi::Number::New(env, y)
                });
            };
            callback_tsfn.NonBlockingCall(callback);
        });

        return env.Null();
    }

    Napi::Value TestFocusedElement(const Napi::CallbackInfo& info) {
        Napi::Env env = info.Env();
        if (!monitor) {
            Napi::Error::New(env, "Monitor not initialized").ThrowAsJavaScriptException();
            return env.Null();
        }

        monitor->test_focused_element();
        return env.Null();
    }

    Napi::Value GetTypingSeq(const Napi::CallbackInfo& info) {
        return Napi::Number::New(info.Env(), static_cast<double>(UIAutomationSelectionMonitor::get_typing_seq()));
    }

    /**
     * Synchronous UIA RangeFromPoint → ExpandToEnclosingUnit(Word).
     * Used for hover-to-lookup. Runs on the calling thread with its own COM STA.
     */
    Napi::Value GetWordAtPoint(const Napi::CallbackInfo& info) {
        Napi::Env env = info.Env();
        if (info.Length() < 2 || !info[0].IsNumber() || !info[1].IsNumber()) {
            Napi::Error::New(env, "getWordAtPoint(x, y) expects two numbers").ThrowAsJavaScriptException();
            return env.Null();
        }

        const int x = info[0].As<Napi::Number>().Int32Value();
        const int y = info[1].As<Napi::Number>().Int32Value();

        HRESULT hrInit = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
        struct ComUninitGuard {
            bool active;
            ~ComUninitGuard() { if (active) CoUninitialize(); }
        } comGuard{ hrInit == S_OK || hrInit == S_FALSE };

        Napi::Object out = Napi::Object::New(env);
        out.Set("text", Napi::String::New(env, ""));
        out.Set("x", Napi::Number::New(env, x));
        out.Set("y", Napi::Number::New(env, y));

        // Phevere's own windows, its file dialogs included: a UIA call into this process from its
        // own main thread blocks it (for over a minute behind a save dialog), and the page looks
        // up its own words anyway.
        const DWORD selfPid = GetCurrentProcessId();
        HWND underRoot = nullptr;
        {
            POINT ownPt = { x, y };
            HWND under = WindowFromPoint(ownPt);
            DWORD pid = 0;
            if (under) {
                GetWindowThreadProcessId(under, &pid);
                underRoot = GetAncestor(under, GA_ROOT);
            }
            if (pid == selfPid) {
                out.Set("own", Napi::Boolean::New(env, true));
                return out;
            }
        }

        const bool selectionPending = monitor && monitor->is_selection_pending();

        CComPtr<IUIAutomation> automation;
        HRESULT hr = CoCreateInstance(__uuidof(CUIAutomation), NULL, CLSCTX_INPROC_SERVER,
                                      __uuidof(IUIAutomation), (void**)&automation);
        if (FAILED(hr) || !automation) {
            if (selectionPending) {
                out.Set("hasSelection", Napi::Boolean::New(env, true));
                out.Set("selectionPending", Napi::Boolean::New(env, true));
            }
            return out;
        }

        auto trimInPlace = [](std::string& s) {
            const char* ws = " \t\r\n\f\v";
            size_t a = s.find_first_not_of(ws);
            if (a == std::string::npos) { s.clear(); return; }
            size_t b = s.find_last_not_of(ws);
            s = s.substr(a, b - a + 1);
        };

        auto pointInRangeRects = [](IUIAutomationTextRange* r, POINT pt, bool& hadValidRect,
                                    double* outAnchorX = nullptr, double* outAnchorY = nullptr) -> bool {
            hadValidRect = false;
            SAFEARRAY* rects = nullptr;
            if (FAILED(r->GetBoundingRectangles(&rects)) || !rects) return false;
            LONG lBound = 0, uBound = -1;
            SafeArrayGetLBound(rects, 1, &lBound);
            SafeArrayGetUBound(rects, 1, &uBound);
            LONG count = (uBound >= lBound) ? (uBound - lBound + 1) : 0;
            bool hit = false;
            double lastX = 0.0, lastY = 0.0;
            if (count >= 4) {
                double* data = nullptr;
                if (SUCCEEDED(SafeArrayAccessData(rects, (void**)&data)) && data) {
                    const double pad = 4.0;
                    for (LONG i = 0; i + 3 < count; i += 4) {
                        const double left = data[i];
                        const double top = data[i + 1];
                        const double width = data[i + 2];
                        const double height = data[i + 3];
                        if (width <= 0 || height <= 0) continue;
                        hadValidRect = true;
                        lastX = left + width / 2.0;
                        lastY = top + height;
                        if (!hit &&
                            pt.x >= left - pad && pt.x <= left + width + pad &&
                            pt.y >= top - pad && pt.y <= top + height + pad) {
                            hit = true;
                            if (!outAnchorX && !outAnchorY) break;
                        }
                    }
                    SafeArrayUnaccessData(rects);
                }
            }
            SafeArrayDestroy(rects);
            if (hadValidRect) {
                if (outAnchorX) *outAnchorX = lastX;
                if (outAnchorY) *outAnchorY = lastY;
            }
            return hit;
        };

        // Inspect live selection in `tp`: records whether a non-empty selection exists
        // (`hasSel`, `selText`), its visual anchor (`hasSelAnchor`, `selAnchorX`, `selAnchorY`),
        // and whether `pt` lands directly inside it (`ptInSel`).
        auto inspectSelection = [&](IUIAutomationTextPattern* tp, POINT pt,
                                    bool& hasSel, std::string& selText, bool& ptInSel,
                                    bool& hasSelAnchor, double& selAnchorX, double& selAnchorY) {
            if (!tp) return;
            CComPtr<IUIAutomationTextRangeArray> sel;
            if (FAILED(tp->GetSelection(&sel)) || !sel) return;
            int len = 0;
            sel->get_Length(&len);
            if (len <= 0) return;
            for (int i = 0; i < len; ++i) {
                CComPtr<IUIAutomationTextRange> r;
                if (FAILED(sel->GetElement(i, &r)) || !r) continue;
                BSTR s = nullptr;
                constexpr int kMaxChars = 2000;
                if (FAILED(r->GetText(kMaxChars + 1, &s)) || !s) continue;
                const UINT rawLen = SysStringLen(s);
                bool nonWs = (rawLen > static_cast<UINT>(kMaxChars));
                for (UINT j = 0; j < rawLen && !nonWs; ++j) {
                    const wchar_t c = s[j];
                    if (c != L' ' && c != L'\t' && c != L'\r' && c != L'\n' && c != L'\f' && c != L'\v') {
                        nonWs = true;
                    }
                }
                std::string raw;
                if (nonWs && rawLen <= static_cast<UINT>(kMaxChars)) {
                    raw = bstrToUtf8(s);
                    trimInPlace(raw);
                }
                SysFreeString(s);
                if (!nonWs) continue;

                hasSel = true;
                if (selText.empty() && !raw.empty()) selText = raw;

                bool hadValidRect = false;
                double ax = 0.0, ay = 0.0;
                bool onRange = pointInRangeRects(r, pt, hadValidRect, &ax, &ay);
                if (hadValidRect && (!hasSelAnchor || onRange)) {
                    hasSelAnchor = true;
                    selAnchorX = ax;
                    selAnchorY = ay;
                }

                if (!ptInSel) {
                    if (!hadValidRect && !onRange) {
                        // Fallback for legacy controls that omit selection bounding rects:
                        // compare the character range at `pt` against the selection endpoints.
                        CComPtr<IUIAutomationTextRange> ptRange;
                        if (SUCCEEDED(tp->RangeFromPoint(pt, &ptRange)) && ptRange) {
                            int cmpStart = 1, cmpEnd = 0;
                            if (SUCCEEDED(r->CompareEndpoints(TextPatternRangeEndpoint_Start, ptRange,
                                                              TextPatternRangeEndpoint_Start, &cmpStart)) &&
                                SUCCEEDED(r->CompareEndpoints(TextPatternRangeEndpoint_End, ptRange,
                                                              TextPatternRangeEndpoint_Start, &cmpEnd)) &&
                                cmpStart <= 0 && cmpEnd > 0) {
                                ptRange->ExpandToEnclosingUnit(TextUnit_Character);
                                bool hadCharRect = false;
                                bool onChar = pointInRangeRects(ptRange, pt, hadCharRect);
                                if (!hadCharRect || onChar) onRange = true;
                            }
                        }
                    }
                    if (onRange) {
                        ptInSel = true;
                        if (!raw.empty()) selText = std::move(raw);
                    }
                }
            }
        };

        auto findTextPattern = [&automation](IUIAutomationElement* start) -> CComPtr<IUIAutomationTextPattern> {
            CComPtr<IUIAutomationTextPattern> tp;
            if (!start) return tp;
            if (SUCCEEDED(start->GetCurrentPattern(UIA_TextPatternId, (IUnknown**)&tp)) && tp) return tp;
            CComPtr<IUIAutomationTreeWalker> walker;
            if (SUCCEEDED(automation->get_ControlViewWalker(&walker)) && walker) {
                CComPtr<IUIAutomationElement> cur = start;
                for (int i = 0; i < 16 && cur && !tp; ++i) {
                    CComPtr<IUIAutomationElement> parent;
                    if (FAILED(walker->GetParentElement(cur, &parent)) || !parent) break;
                    cur = parent;
                    tp.Release();
                    cur->GetCurrentPattern(UIA_TextPatternId, (IUnknown**)&tp);
                }
            }
            return tp;
        };

        auto isPasswordElement = [&automation](IUIAutomationElement* start) -> bool {
            if (!start) return false;
            auto checkOne = [](IUIAutomationElement* el) -> bool {
                VARIANT v;
                VariantInit(&v);
                const bool yes =
                    SUCCEEDED(el->GetCurrentPropertyValue(UIA_IsPasswordPropertyId, &v)) &&
                    v.vt == VT_BOOL && v.boolVal == VARIANT_TRUE;
                VariantClear(&v);
                return yes;
            };
            if (checkOne(start)) return true;
            CComPtr<IUIAutomationTreeWalker> walker;
            if (FAILED(automation->get_ControlViewWalker(&walker)) || !walker) return false;
            CComPtr<IUIAutomationElement> cur = start;
            for (int i = 0; i < 6 && cur; ++i) {
                CComPtr<IUIAutomationElement> parent;
                if (FAILED(walker->GetParentElement(cur, &parent)) || !parent) break;
                cur = parent;
                if (checkOne(cur)) return true;
            }
            return false;
        };

        POINT pt = { x, y };
        CComPtr<IUIAutomationElement> element;
        CComPtr<IUIAutomationTextPattern> textPattern;
        if (SUCCEEDED(automation->ElementFromPoint(pt, &element)) && element) {
            if (isPasswordElement(element)) {
                return out;
            }
            textPattern = findTextPattern(element);
        }

        bool hasSel = selectionPending;
        std::string selText;
        bool ptInSel = false;
        bool hasSelAnchor = false;
        double selAnchorX = 0.0, selAnchorY = 0.0;

        // 1. Inspect the hovered text control first (works even while a Phevere pop-up has focus).
        if (textPattern) {
            inspectSelection(textPattern, pt, hasSel, selText, ptInSel, hasSelAnchor, selAnchorX, selAnchorY);
        }

        // 2. If not found on the hovered control, check the active non-Phevere focused control
        // ONLY when the pointer is over that same top-level window (never leak an occluded
        // window's selection into a different window stacked in front of it).
        if (selText.empty() && !ptInSel) {
            HWND fg = GetForegroundWindow();
            DWORD fgPid = 0;
            if (fg) GetWindowThreadProcessId(fg, &fgPid);
            HWND fgRoot = fg ? GetAncestor(fg, GA_ROOT) : nullptr;
            if (fg && fgPid != selfPid && (!underRoot || !fgRoot || underRoot == fgRoot)) {
                CComPtr<IUIAutomationElement> focused;
                if (SUCCEEDED(automation->GetFocusedElement(&focused)) && focused) {
                    VARIANT v;
                    VariantInit(&v);
                    DWORD focusedPid = 0;
                    if (SUCCEEDED(focused->GetCurrentPropertyValue(UIA_ProcessIdPropertyId, &v))) {
                        if (v.vt == VT_I4) focusedPid = static_cast<DWORD>(v.lVal);
                        else if (v.vt == VT_INT) focusedPid = static_cast<DWORD>(v.intVal);
                    }
                    VariantClear(&v);
                    if (focusedPid != selfPid && !isPasswordElement(focused)) {
                        CComPtr<IUIAutomationTextPattern> focusedTp = findTextPattern(focused);
                        inspectSelection(focusedTp, pt, hasSel, selText, ptInSel, hasSelAnchor, selAnchorX, selAnchorY);
                    }
                }
            }
        }

        // 3. Non-UIA hosts (terminals, canvas PDFs): match only a drag on the same top-level window
        // that actually captured text.
        if (!textPattern && selText.empty() && monitor) {
            std::string dragText;
            if (monitor->match_captured_drag(pt, underRoot, dragText)) {
                trimInPlace(dragText);
                if (!dragText.empty()) {
                    hasSel = true;
                    selText = std::move(dragText);
                    ptInSel = true;
                }
            }
        }

        if (hasSel) out.Set("hasSelection", Napi::Boolean::New(env, true));
        if (selectionPending) out.Set("selectionPending", Napi::Boolean::New(env, true));
        if (!selText.empty()) out.Set("selectionText", Napi::String::New(env, selText));
        if (hasSelAnchor) {
            Napi::Object anchor = Napi::Object::New(env);
            anchor.Set("x", Napi::Number::New(env, selAnchorX));
            anchor.Set("y", Napi::Number::New(env, selAnchorY));
            out.Set("selectionAnchor", anchor);
        }
        // Always emit explicit boolean pointInSelection so callers distinguish "live selection
        // exists elsewhere (pointInSelection === false)" from legacy mocks (undefined).
        out.Set("pointInSelection", Napi::Boolean::New(env, ptInSel));

        // When the pointer is directly inside the selection, the whole selection wins; skip word read.
        if (ptInSel || !textPattern) {
            return out;
        }

        CComPtr<IUIAutomationTextRange> range;
        hr = textPattern->RangeFromPoint(pt, &range);
        if (FAILED(hr) || !range) {
            return out;
        }

        // Prefer Word; fall back to Character for CJK editors that don't expose words.
        range->ExpandToEnclosingUnit(TextUnit_Word);
        BSTR bstr = nullptr;
        range->GetText(64, &bstr);
        std::string text;
        if (bstr) {
            if (SysStringLen(bstr) > 0) text = bstrToUtf8(bstr);
            SysFreeString(bstr);
            bstr = nullptr;
        }

        trimInPlace(text);

        if (text.empty() || text.size() > 64) {
            range->ExpandToEnclosingUnit(TextUnit_Character);
            range->GetText(8, &bstr);
            if (bstr) {
                if (SysStringLen(bstr) > 0) text = bstrToUtf8(bstr);
                SysFreeString(bstr);
            }
            trimInPlace(text);
        }

        // Cap absurd expansions (some hosts expand to the whole paragraph).
        if (text.size() > 64) {
            text = text.substr(0, 64);
            trimInPlace(text);
        }

        out.Set("text", Napi::String::New(env, text));

        // Best-effort bounding rect for popup anchoring and hit validation.
        // Inspect every rect in the array and prefer one containing `pt` (wrapped words).
        SAFEARRAY* rects = nullptr;
        if (SUCCEEDED(range->GetBoundingRectangles(&rects)) && rects) {
            LONG lBound = 0, uBound = -1;
            SafeArrayGetLBound(rects, 1, &lBound);
            SafeArrayGetUBound(rects, 1, &uBound);
            LONG count = (uBound >= lBound) ? (uBound - lBound + 1) : 0;
            if (count >= 4) {
                double* data = nullptr;
                if (SUCCEEDED(SafeArrayAccessData(rects, (void**)&data)) && data) {
                    bool foundRect = false;
                    double bestLeft = 0, bestTop = 0, bestWidth = 0, bestHeight = 0;
                    const double pad = 2.0;
                    for (LONG i = 0; i + 3 < count; i += 4) {
                        double left = data[i], top = data[i + 1], width = data[i + 2], height = data[i + 3];
                        if (width <= 0 || height <= 0) continue;
                        if (!foundRect) {
                            bestLeft = left; bestTop = top; bestWidth = width; bestHeight = height;
                            foundRect = true;
                        }
                        if (pt.x >= left - pad && pt.x <= left + width + pad &&
                            pt.y >= top - pad && pt.y <= top + height + pad) {
                            bestLeft = left; bestTop = top; bestWidth = width; bestHeight = height;
                            break;
                        }
                    }
                    if (foundRect) {
                        out.Set("x", Napi::Number::New(env, bestLeft + bestWidth / 2.0));
                        out.Set("y", Napi::Number::New(env, bestTop + bestHeight));
                        // Physical-pixel word box. Some hosts (Chromium at non-100% page zoom or
                        // caret-fallback controls) answer RangeFromPoint with a distant word;
                        // callers check that the queried point is inside this box.
                        Napi::Object box = Napi::Object::New(env);
                        box.Set("x", Napi::Number::New(env, bestLeft));
                        box.Set("y", Napi::Number::New(env, bestTop));
                        box.Set("width", Napi::Number::New(env, bestWidth));
                        box.Set("height", Napi::Number::New(env, bestHeight));
                        out.Set("bounds", box);
                    }
                    SafeArrayUnaccessData(rects);
                }
            }
            SafeArrayDestroy(rects);
        }

        return out;
    }
};

Napi::Object Init(Napi::Env env, Napi::Object exports) {
    return UIAutomationSelectionMonitorWrapper::Init(env, exports);
}

NODE_API_MODULE(uiautomation_selection_monitor, Init)
