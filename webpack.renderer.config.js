const { rules } = require('./webpack.rules');
const { plugins } = require('./webpack.plugins');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const path = require('path');

// Add CSS loader to rules and filter out problematic rules for renderer
const rendererRules = rules.filter(rule => {
  // Exclude the asset relocator loader from renderer process
  if (rule.use && typeof rule.use === 'object' && rule.use.loader === '@vercel/webpack-asset-relocator-loader') {
    return false;
  }
  return true;
});

rendererRules.push({
  test: /\.css$/,
  use: [{ loader: 'style-loader' }, { loader: 'css-loader' }],
});

// Bundled @fontsource fonts (pop-up): emit the font files next to the page.
rendererRules.push({
  test: /\.(woff2?|ttf|otf)$/,
  type: 'asset/resource',
});

const isProduction =
  process.env.NODE_ENV === 'production' ||
  Boolean(process.env.PHEVERE_PACK_PLATFORM || process.env.PHEVERE_PACK_ARCH) ||
  process.argv.some((arg) => arg === 'package' || arg === 'make' || arg === 'publish');

const rendererConfig = {
  // Do NOT set a global `entry` here. Forge's Webpack plugin supplies
  // per-window entries (main_window, popup_window, …). A leftover
  // `entry: './src/renderer.ts'` can be merged into the popup bundle and
  // inject main-window CSS/JS into the lookup toolstrip.
  ...(isProduction ? { devtool: false } : {}),
  module: {
    rules: rendererRules,
  },
  plugins,
  resolve: {
    extensions: ['.js', '.ts', '.jsx', '.tsx', '.css'],
    alias: {
      '@phevere/core': path.resolve(__dirname, 'packages/core/src'),
      // ts-loader compiles `import * as THREE from 'three'` to require(), which picks three's
      // CommonJS build. That build calls process.emitWarning() when it loads, and the renderer
      // has no `process`, so the 3D map failed to load and the desktop drew the flat fallback.
      // The ES module build is the one three.js supports and the one the phone (Vite) uses.
      three$: path.join(path.dirname(require.resolve('three')), 'three.module.js'),
    },
    fallback: {
      "path": false, // Disable path module in renderer
      "fs": false,   // Disable fs module in renderer
      "crypto": false, // Disable crypto module in renderer
      "stream": false, // Disable stream module in renderer
      "util": false,   // Disable util module in renderer
      "buffer": false, // Disable buffer module in renderer
      "url": false,    // Disable url module in renderer
      "querystring": false, // Disable querystring module in renderer
      "http": false,   // Disable http module in renderer
      "https": false,  // Disable https module in renderer
      "os": false,     // Disable os module in renderer
      "assert": false, // Disable assert module in renderer
      "constants": false, // Disable constants module in renderer
      "events": false, // Disable events module in renderer
      "punycode": false, // Disable punycode module in renderer
      "string_decoder": false, // Disable string_decoder module in renderer
      "tty": false,    // Disable tty module in renderer
      "zlib": false,   // Disable zlib module in renderer
    },
  },
};

module.exports = { rendererConfig }; 