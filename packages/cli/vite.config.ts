// @date 2026-12-29
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => {
  const testBuild = mode === 'test';
  const outDir = fileURLToPath(
    new URL(testBuild ? './dist-test/src/aiui/workbench/' : './dist/aiui/workbench/', import.meta.url),
  );
  return {
    root: fileURLToPath(new URL('./workbench/', import.meta.url)),
    base: './',
    publicDir: false,
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      outDir,
      emptyOutDir: true,
      target: 'es2022',
      modulePreload: false,
      rolldownOptions: {
        external: ['./waft/index.js'],
        output: {
          entryFileNames: 'workbench-ui.js',
          codeSplitting: false,
        },
        onwarn(warning, forward) {
          // 工作台只在浏览器运行，不消费依赖的 React Server Components 指令。
          if (warning.code === 'MODULE_LEVEL_DIRECTIVE' && warning.message.includes('"use client"')) return;
          forward(warning);
        },
      },
    },
  };
});
