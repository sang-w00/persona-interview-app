import js from '@eslint/js';
import ts from 'typescript-eslint';
import globals from 'globals';
export default ts.config({ ignores: ['dist/**', 'dist-pages/**', 'node_modules/**', 'test-results/**', 'playwright-report/**', '.data/**', '.wrangler/**', 'public/pdfjs/**', 'public/studio-vision/**', 'nonverbal/harness/public/**', '.sites-runtime/**'] }, js.configs.recommended, ...ts.configs.recommended, { files: ['**/*.{ts,tsx,js,mjs,cjs}'], languageOptions: { globals: { ...globals.browser, ...globals.node } }, rules: { '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }] } });
