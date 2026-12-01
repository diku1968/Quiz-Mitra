import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

const htmlPages = [
  'index.html',
  'login.html',
  'signup.html',
  'dashboard.html',
  'discover.html',
  'create-quiz.html',
  'my-quizzes.html',
  'join.html',
  'host.html',
  'play.html',
  'game-screen.html',
  'results.html',
  'profile.html',
  'admin.html',
];

const rootDir = import.meta.dirname;

const input = Object.fromEntries(
  htmlPages.map((file) => [file.replace(/\.html$/, ''), path.resolve(rootDir, file)]),
);

export default defineConfig(() => {
  return {
    base: './',
    plugins: [
      {
        name: 'copy-static-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(rootDir, 'dist');
          const srcAssets = path.resolve(rootDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
          for (const cfFile of ['_redirects', '_headers']) {
            const srcFile = path.resolve(rootDir, cfFile);
            if (fs.existsSync(distDir) && fs.existsSync(srcFile)) {
              fs.cpSync(srcFile, path.resolve(distDir, cfFile), {force: true});
            }
          }
        },
      },
    ],
    build: {
      rollupOptions: {
        input,
      },
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
