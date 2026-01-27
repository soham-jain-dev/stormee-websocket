import resolve from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import typescript from '@rollup/plugin-typescript';
import peerDepsExternal from 'rollup-plugin-peer-deps-external';

const TARGET = process.env.TARGET || 'core';

const configs = {
  core: {
    input: 'src/core/index.ts',
    output: [
      {
        file: 'dist/core/index.js',
        format: 'cjs',
        sourcemap: true,
      },
      {
        file: 'dist/core/index.esm.js',
        format: 'esm',
        sourcemap: true,
      },
    ],
    plugins: [
      resolve({ browser: true }),
      commonjs(),
      typescript({
        tsconfig: './tsconfig.json',
        declaration: true,
        declarationDir: 'dist/core',
        rootDir: 'src',
      }),
    ],
    external: ['@msgpack/msgpack', 'opus-decoder', 'eventemitter3'],
  },
  react: {
    input: 'src/react/index.ts',
    output: [
      {
        file: 'dist/react/index.js',
        format: 'cjs',
        sourcemap: true,
      },
      {
        file: 'dist/react/index.esm.js',
        format: 'esm',
        sourcemap: true,
      },
    ],
    plugins: [
      peerDepsExternal(),
      resolve({ browser: true }),
      commonjs(),
      typescript({
        tsconfig: './tsconfig.json',
        declaration: true,
        declarationDir: 'dist/react',
        rootDir: 'src',
      }),
    ],
    external: ['react', '@msgpack/msgpack', 'opus-decoder', 'eventemitter3'],
  },
  vscode: {
    input: 'src/vscode/index.ts',
    output: [
      {
        file: 'dist/vscode/index.js',
        format: 'cjs',
        sourcemap: true,
      },
      {
        file: 'dist/vscode/index.esm.js',
        format: 'esm',
        sourcemap: true,
      },
    ],
    plugins: [
      resolve({ browser: false }),
      commonjs(),
      typescript({
        tsconfig: './tsconfig.json',
        declaration: true,
        declarationDir: 'dist/vscode',
        rootDir: 'src',
      }),
    ],
    external: ['vscode', '@msgpack/msgpack', 'opus-decoder', 'eventemitter3'],
  },
};

export default configs[TARGET];
