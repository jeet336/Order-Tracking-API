import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  // .github/modernize/ is written by a VS Code extension (git-ignored there); not our code.
  { ignores: ['dist/', 'coverage/', 'node_modules/', '.github/modernize/'] },
  js.configs.recommended,
  // "TypeChecked" rules use the TypeScript compiler, so they catch real bugs such as
  // a forgotten `await` on a database call (@typescript-eslint/no-floating-promises).
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        projectService: { allowDefaultProject: ['*.js'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  { files: ['**/*.js'], extends: [tseslint.configs.disableTypeChecked] },
  prettier, // last: turns off any style rules that would fight Prettier
);
