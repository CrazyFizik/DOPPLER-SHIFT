// A component file takes its class name in PascalCase. Use that name to check the C# style
// as each component migrates, while legacy modules keep their current style.

import stylistic from '@stylistic/eslint-plugin';
import tseslint from 'typescript-eslint';

/** PascalCase with optional unit suffixes: `Range_km`, `SearchPrf_Hz`. */
const Pascal = { regex: '^[A-Z][A-Za-z0-9]*(_[A-Za-z0-9]+)*$', match: true };
/** camelCase with optional unit suffixes: `range_km`, `band_GHz`. */
const Camel = { regex: '^[a-z][A-Za-z0-9]*(_[A-Za-z0-9]+)*$', match: true };
/** Private and protected fields: `_camelCase`, `_range_km`. */
const PrivateField = { regex: '^_[a-z][A-Za-z0-9]*(_[A-Za-z0-9]+)*$', match: true };
/** The e prefix distinguishes domain enums from classes with the same stem. */
const EnumName = { regex: '^e[A-Z][A-Za-z0-9]*$', match: true };

export default tseslint.config({
    files: ['src/**/[A-Z]*.ts'],
    languageOptions: { parser: tseslint.parser },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    plugins: { '@stylistic': stylistic, '@typescript-eslint': tseslint.plugin },
    rules: {
        '@stylistic/brace-style': ['error', 'allman', { allowSingleLine: true }],
        '@stylistic/indent': ['error', 4],
        '@typescript-eslint/explicit-member-accessibility': ['error', { accessibility: 'explicit' }],
        '@typescript-eslint/explicit-function-return-type': ['error', { allowExpressions: true, allowTypedFunctionExpressions: true }],
        'max-classes-per-file': ['error', 1],
        'no-restricted-syntax': ['error',
            { selector: ':function[generator=true]', message: 'No generators: they do not port to C#.' },
            { selector: 'Program > VariableDeclaration[kind="let"], Program > ExportNamedDeclaration > VariableDeclaration[kind="let"]', message: 'No module-level mutable state.' },
        ],
        '@typescript-eslint/naming-convention': ['error',
            { selector: 'typeLike', format: ['PascalCase'] },
            { selector: 'enum', format: null, custom: EnumName },
            { selector: 'enumMember', format: null, custom: Pascal },
            { selector: ['classMethod', 'classProperty', 'accessor', 'parameterProperty', 'typeMethod'], format: null, custom: Pascal },
            { selector: ['classProperty', 'parameterProperty'], modifiers: ['private'], format: null, custom: PrivateField },
            { selector: ['classProperty', 'parameterProperty'], modifiers: ['protected'], format: null, custom: PrivateField },
            // Constants and static read-only values are PascalCase at any access level.
            { selector: 'classProperty', modifiers: ['static', 'readonly'], format: null, custom: Pascal },
            { selector: 'classProperty', modifiers: ['private', 'static', 'readonly'], format: null, custom: Pascal },
            // Renaming an override before its base method would break dispatch.
            { selector: ['classMethod', 'accessor'], modifiers: ['override'], format: null },
            { selector: 'function', format: null, custom: Pascal },
            { selector: 'variable', format: null, custom: Camel },
            { selector: 'variable', modifiers: ['global'], format: null, custom: Pascal },
            { selector: 'variable', modifiers: ['destructured'], format: null },
            { selector: 'parameter', format: null, custom: Camel, leadingUnderscore: 'allow' },
        ],
    },
});
