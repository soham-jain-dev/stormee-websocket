import resolve from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import typescript from '@rollup/plugin-typescript';
import peerDepsExternal from 'rollup-plugin-peer-deps-external';
import dts from 'rollup-plugin-dts';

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
        declarationDir: 'dist/core/types',
        rootDir: 'src/core',
        outDir: 'dist/core',
      }),
    ],
    external: ['@msgpack/msgpack', 'opus-decoder', 'eventemitter3'],
  },
  'core-dts': {
    input: 'dist/core/types/index.d.ts',
    output: {
      file: 'dist/core/index.d.ts',
      format: 'esm',
    },
    plugins: [dts()],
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
        declarationDir: 'dist/react/types',
        rootDir: 'src',
        outDir: 'dist/react',
      }),
    ],
    external: ['react', '@msgpack/msgpack', 'opus-decoder', 'eventemitter3'],
  },
  'react-dts': {
    input: 'dist/react/types/react/index.d.ts',
    output: {
      file: 'dist/react/index.d.ts',
      format: 'esm',
    },
    plugins: [dts()],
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
        declarationDir: 'dist/vscode/types',
        rootDir: 'src',
        outDir: 'dist/vscode',
      }),
    ],
    external: ['vscode', '@msgpack/msgpack', 'opus-decoder', 'eventemitter3'],
  },
  'vscode-dts': {
    input: 'dist/vscode/types/vscode/index.d.ts',
    output: {
      file: 'dist/vscode/index.d.ts',
      format: 'esm',
    },
    plugins: [dts()],
    external: ['vscode', '@msgpack/msgpack', 'opus-decoder', 'eventemitter3'],
  },
};

export default configs[TARGET];
