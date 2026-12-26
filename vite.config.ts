import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Surgically strips the 3 dead-code `Function(...)` fallback polyfills bundled inside
 * `mqtt/dist/mqtt.esm.js` (2x regeneratorRuntime + 1x function-bind) so the MV3 bundle
 * contains zero `Function(` / `eval(` occurrences for Chrome Web Store & Edge Add-ons
 * static scanners without altering MQTT runtime behavior.
 */
function stripMqttDynamicFunctionPolyfills(): Plugin {
  return {
    name: 'strip-mqtt-dynamic-function-polyfills',
    enforce: 'pre',
    transform(code, id) {
      const normalizedId = id.replace(/\\/g, '/');
      if (!normalizedId.includes('/node_modules/mqtt/dist/mqtt.esm.js')) {
        return null;
      }

      let next = code.replace(
        /Function\("r",\s*"regeneratorRuntime = r"\)\(([a-zA-Z_$][\w$]*)\)/g,
        '((globalThis.regeneratorRuntime=$1),void 0)'
      );
      next = next.replace(
        /Function\("binder",\s*"return function \("\+[^)]+\)\+"\)\{ return binder\.apply\(this,arguments\); \}"\)\(([a-zA-Z_$][\w$]*)\)/g,
        '(function(){return $1.apply(this,arguments)})'
      );

      if (next === code) {
        return null;
      }
      return { code: next, map: null };
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [stripMqttDynamicFunctionPolyfills(), react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
  },
});
