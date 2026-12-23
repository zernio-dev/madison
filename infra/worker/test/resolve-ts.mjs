// Node runs the tests with its own type stripping, which needs the file extension in an import. The core's limits
// (packages/core/limits) import their neighbours without one, as their bundler and vitest allow: this hook adds `.ts`.
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (error?.code !== 'ERR_MODULE_NOT_FOUND' || !specifier.startsWith('.') || /\.[cm]?[jt]s$/.test(specifier)) throw error;
      return next(`${specifier}.ts`, context);
    }
  },
});
