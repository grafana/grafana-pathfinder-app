import { defineConfig } from 'eslint/config';
import ts from 'typescript';
import baseConfig from './.config/eslint.config.mjs';

// ---------------------------------------------------------------------------
// Phase 5: Tier model constants (Epic #603)
// Mirror of TIER_MAP from src/validation/import-graph.ts.
// Keep in sync — the ratchet tests in architecture.test.ts are the source of
// truth; these rules provide faster editor-time feedback on the same boundaries.
// ---------------------------------------------------------------------------

const TIER_2_ENGINES = [
  'context-engine',
  'docs-retrieval',
  'interactive-engine',
  'requirements-manager',
  'learning-paths',
  'package-engine',
  'snippet-engine',
  'hooks',
];
const TIER_1_PLUS = [
  'lib',
  'security',
  'styles',
  'global-state',
  'utils',
  'validation',
  'recovery',
  'completion-records',
  ...TIER_2_ENGINES,
  'integrations',
  'components',
  'pages',
];
const TIER_2_PLUS = [...TIER_2_ENGINES, 'integrations', 'components', 'pages'];
const TIER_3_PLUS = ['integrations', 'components', 'pages'];
const TIER_4 = ['components', 'pages'];

/**
 * Build a regex pattern that matches relative imports escaping to a banned
 * top-level directory. Matches `../dir`, `../../dir`, etc. but NOT `./dir`
 * (same-module sub-directory).
 *
 * Known limitation: a file in engine/sub-a/ importing ../sub-b/ where sub-b
 * shares a name with a banned top-level dir would false-positive. This only
 * affects docs-retrieval/components/ today and is extremely unlikely to occur
 * from a sibling sub-directory.
 */
function bannedDirRegex(dirs) {
  return `^\\.\\./+(\\.\\./)*(?:${dirs.join('|')})(/|$)`;
}

const USER_FACING_NAME_MESSAGE =
  'Users know this plugin as "Interactive learning", never "Pathfinder" (the internal name). ' +
  'Use "interactive learning" in UI text, t() defaults, aria-labels, and alt text. Identifiers, keys, and logs may keep the internal name.';

// Mirrors Grafana13_3TypographyVariant in src/styles/typography-compat.ts.
const GRAFANA_13_3_TYPOGRAPHY_VARIANTS = new Set(['xxl', 'xl', 'lg', 'md', 'base', 'sm']);

function staticKeyName(key, computed) {
  if (!computed && key.type === 'Identifier') {
    return key.name;
  }
  if (key.type === 'Literal' && typeof key.value === 'string') {
    return key.value;
  }
  if (key.type === 'TemplateLiteral' && key.expressions.length === 0) {
    return key.quasis[0].value.cooked;
  }
  return null;
}

// Without type information (plain JS), fall back to matching `typography.<variant>` by shape.
function syntacticVisitors(report) {
  const isTypography = (node) =>
    (node.type === 'Identifier' && node.name === 'typography') ||
    (node.type === 'MemberExpression' && staticKeyName(node.property, node.computed) === 'typography');
  return {
    MemberExpression(node) {
      const name = staticKeyName(node.property, node.computed);
      if (GRAFANA_13_3_TYPOGRAPHY_VARIANTS.has(name) && isTypography(node.object)) {
        report(node, name);
      }
    },
  };
}

// Flags reads TypeScript assumes always exist; optional views such as HostTypography must handle the missing case.
function typedVisitors(report, parserServices) {
  const checker = parserServices.program.getTypeChecker();
  const tsNode = (node) => parserServices.esTreeNodeToTSNodeMap.get(node);

  const keyNames = (key, computed) => {
    const name = staticKeyName(key, computed);
    if (name !== null) {
      return [name];
    }
    if (!computed) {
      return [];
    }
    const keyType = checker.getTypeAtLocation(tsNode(key));
    const type = checker.getBaseConstraintOfType(keyType) ?? keyType;
    return (type.isUnion() ? type.types : [type]).filter((part) => part.isStringLiteral()).map((part) => part.value);
  };

  const isRequired13_3Variant = (property) =>
    Boolean(property) &&
    (property.flags & ts.SymbolFlags.Optional) === 0 &&
    (property.declarations ?? []).some(
      (declaration) =>
        ts.isPropertySignature(declaration) &&
        ts.isInterfaceDeclaration(declaration.parent) &&
        declaration.parent.name.text === 'ThemeTypographyVariantTypes'
    );

  const check = (reportNode, objectType, names) => {
    const type = checker.getNonNullableType(objectType);
    for (const name of names) {
      if (GRAFANA_13_3_TYPOGRAPHY_VARIANTS.has(name) && isRequired13_3Variant(checker.getPropertyOfType(type, name))) {
        report(reportNode, name);
        return;
      }
    }
  };

  return {
    MemberExpression(node) {
      const names = keyNames(node.property, node.computed);
      if (names.some((name) => GRAFANA_13_3_TYPOGRAPHY_VARIANTS.has(name))) {
        check(node, checker.getTypeAtLocation(tsNode(node.object)), names);
      }
    },
    ObjectPattern(node) {
      const target = tsNode(node);
      const patternType = ts.isObjectLiteralExpression(target)
        ? checker.getTypeOfAssignmentPattern(target)
        : checker.getTypeAtLocation(target);
      for (const property of node.properties) {
        if (property.type === 'Property') {
          check(property, patternType, keyNames(property.key, property.computed));
        }
      }
    },
  };
}

const noGrafana13_3TypographyVariants = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      variant:
        'theme.typography.{{name}} only exists from Grafana 13.3, and plugin.json still supports older hosts whose theme lacks it. ' +
        "Use typographyVariant(theme, '{{name}}') from src/styles/typography-compat.ts.",
    },
  },
  create(context) {
    const parserServices = context.sourceCode.parserServices;
    const report = (node, name) => context.report({ node, messageId: 'variant', data: { name } });
    return parserServices?.program ? typedVisitors(report, parserServices) : syntacticVisitors(report);
  },
};

const TEST_UTILS_PATTERN = {
  regex: bannedDirRegex(['test-utils']),
  message: 'Production code must not import from test-utils/. Test helpers are for test files only.',
};

/**
 * Build a config block for a set of source directories with the given
 * import restriction patterns. The test-utils ban is always included —
 * this avoids a separate global block that would override the tier-specific
 * patterns (ESLint flat config: last matching rule wins for same rule name).
 */
function tierBoundaryConfig(sourceDirs, patterns) {
  return {
    files: sourceDirs.map((d) => `src/${d}/**/*.{ts,tsx}`),
    ignores: ['**/*.test.*', '**/*.spec.*'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: ['moment'],
          patterns: [...patterns, TEST_UTILS_PATTERN],
        },
      ],
    },
  };
}

export default defineConfig([
  {
    ignores: [
      '**/logs',
      '**/*.log',
      '**/npm-debug.log*',
      '**/yarn-debug.log*',
      '**/yarn-error.log*',
      '**/.pnpm-debug.log*',
      '**/node_modules/',
      '.yarn/cache',
      '.yarn/unplugged',
      '.yarn/build-state.yml',
      '.yarn/install-state.gz',
      '**/.pnp.*',
      '**/pids',
      '**/*.pid',
      '**/*.seed',
      '**/*.pid.lock',
      '**/lib-cov',
      '**/coverage',
      '**/dist/',
      '**/artifacts/',
      '**/work/',
      '**/ci/',
      'test-results/',
      'playwright-report/',
      'blob-report/',
      'playwright/.cache/',
      'playwright/.auth/',
      '**/.idea',
      '**/.eslintcache',
      '**/.DS_Store',
      '**/.hippo',
      '**/temp/',
      '**/plans/',
    ],
  },
  ...baseConfig,

  {
    plugins: { pathfinder: { rules: { 'no-grafana-13-3-typography-variants': noGrafana13_3TypographyVariants } } },
    rules: {
      'pathfinder/no-grafana-13-3-typography-variants': 'error',
    },
  },

  // console.warn/error must go through the Faro-backed logger (src/lib/logging.ts)
  // so warnings and errors reach frontend observability. console.log/info/debug
  // stay local-only by design. The CLI is a Node tool where console IS the output.
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.*', '**/*.spec.*', 'src/cli/**', 'src/test-utils/**', 'src/lib/logging.ts'],
    rules: {
      'no-console': ['error', { allow: ['log', 'info', 'debug'] }],
    },
  },

  // Phase 6: Security and architecture lint rules (Epic #603)
  // Mechanically enforce security patterns (F1, F5) and architecture patterns.
  // Test files are excluded — they legitimately use innerHTML for DOM setup/teardown.
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.*', '**/*.spec.*'],
    rules: {
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        {
          allowDefaultCaseForExhaustiveSwitch: true,
          considerDefaultExhaustiveForUnions: false,
          requireDefaultForNonUnion: false,
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message:
            'Avoid dangerouslySetInnerHTML — it bypasses React and risks XSS (F1). ' +
            'Use sanitizeDocumentationHTML() with parseHTMLToComponents() instead. ' +
            'If raw HTML injection is truly needed, wrap with sanitizeDocumentationHTML() and add an eslint-disable with justification.',
        },
        {
          selector: "AssignmentExpression[left.property.name='innerHTML']",
          message:
            'Avoid .innerHTML assignment — it bypasses React and risks XSS (F5). ' +
            'Use textContent for plain text, or sanitizeDocumentationHTML() if HTML structure is required.',
        },
        {
          selector: "AssignmentExpression[left.property.value='innerHTML']",
          message:
            'Avoid .innerHTML assignment — it bypasses React and risks XSS (F5). ' +
            'Use textContent for plain text, or sanitizeDocumentationHTML() if HTML structure is required.',
        },
        {
          selector: "AssignmentExpression[left.property.name='outerHTML']",
          message:
            'Avoid .outerHTML assignment — it replaces DOM using parsed HTML and risks XSS (F5). ' +
            'Use DOM methods for structure, or sanitizeDocumentationHTML() if HTML structure is required.',
        },
        {
          selector: "AssignmentExpression[left.property.value='outerHTML']",
          message:
            'Avoid .outerHTML assignment — it replaces DOM using parsed HTML and risks XSS (F5). ' +
            'Use DOM methods for structure, or sanitizeDocumentationHTML() if HTML structure is required.',
        },
        {
          selector:
            "MemberExpression[object.type='TSAsExpression'][object.expression.name='window'][object.typeAnnotation.type='TSAnyKeyword'][property.name=/^__/]",
          message:
            'Do not bypass the typed Pathfinder window-global contract with a window cast. ' +
            'Declare the global in src/types/window-globals.ts and access it through window directly.',
        },
        {
          selector:
            "MemberExpression[object.type='TSAsExpression'][object.expression.name='window'][object.typeAnnotation.type='TSAnyKeyword'][computed=true][property.type='Literal'][property.value=/^__/]",
          message:
            'Do not bypass the typed Pathfinder window-global contract with a window cast. ' +
            'Declare the global in src/types/window-globals.ts and access it through window directly.',
        },
        {
          selector:
            "MemberExpression[object.type='TSAsExpression'][object.expression.type='TSAsExpression'][object.expression.expression.type='Identifier'][object.expression.expression.name='window'][property.name=/^__/]",
          message:
            'Do not bypass the typed Pathfinder window-global contract with a window cast. ' +
            'Declare the global in src/types/window-globals.ts and access it through window directly.',
        },
        {
          selector:
            "MemberExpression[object.type='TSAsExpression'][object.expression.type='TSAsExpression'][object.expression.expression.type='Identifier'][object.expression.expression.name='window'][computed=true][property.type='Literal'][property.value=/^__/]",
          message:
            'Do not bypass the typed Pathfinder window-global contract with a window cast. ' +
            'Declare the global in src/types/window-globals.ts and access it through window directly.',
        },
        {
          selector: 'JSXText[value=/Pathfinder/]',
          message: USER_FACING_NAME_MESSAGE,
        },
        {
          selector:
            'JSXAttribute[name.name=/^(aria-label|alt|title|placeholder|label|description|text|tooltip)$/] Literal[value=/Pathfinder/]',
          message: USER_FACING_NAME_MESSAGE,
        },
        {
          selector: "CallExpression[callee.name='t'][arguments.1.value=/Pathfinder/]",
          message: USER_FACING_NAME_MESSAGE,
        },
        {
          selector: "CallExpression[callee.property.name='insertAdjacentHTML']",
          message:
            'Avoid insertAdjacentHTML() — it parses strings as HTML and risks XSS (F5). ' +
            'Use DOM methods for structure, or sanitizeDocumentationHTML() if HTML structure is required.',
        },
        {
          selector: "CallExpression[callee.property.value='insertAdjacentHTML']",
          message:
            'Avoid insertAdjacentHTML() — it parses strings as HTML and risks XSS (F5). ' +
            'Use DOM methods for structure, or sanitizeDocumentationHTML() if HTML structure is required.',
        },
        {
          selector: "AssignmentExpression[left.object.name='script'][left.property.name='src'][right.type!='Literal']",
          message:
            'Avoid dynamic script.src assignment — it can load attacker-controlled code (F5). ' +
            'Use an approved fixed script URL or a narrowly reviewed loader.',
        },
        {
          selector: "AssignmentExpression[left.object.name='script'][left.property.value='src'][right.type!='Literal']",
          message:
            'Avoid dynamic script.src assignment — it can load attacker-controlled code (F5). ' +
            'Use an approved fixed script URL or a narrowly reviewed loader.',
        },
        {
          selector:
            "CallExpression[callee.object.name='document'][callee.property.name='createElement'][arguments.0.value='script']",
          message:
            'Avoid direct script element creation — script loading is an F5 sink and needs a fixed URL or reviewed loader. ' +
            'If this is an approved static loader, add a narrow eslint-disable with justification.',
        },
        {
          selector: "ClassDeclaration[superClass.name='Component']",
          message:
            'Use function components with hooks instead of class components. ' +
            'Exception: error boundaries require componentDidCatch which has no hook equivalent.',
        },
        {
          selector: "ClassDeclaration[superClass.name='PureComponent']",
          message: 'Use function components with React.memo() instead of PureComponent.',
        },
        {
          selector: "ClassDeclaration[superClass.property.name='Component']",
          message:
            'Use function components with hooks instead of class components. ' +
            'Exception: error boundaries require componentDidCatch which has no hook equivalent.',
        },
        {
          selector: "ClassDeclaration[superClass.property.name='PureComponent']",
          message: 'Use function components with React.memo() instead of PureComponent.',
        },
        {
          selector: "JSXAttribute[name.name='draggable']:not([value.expression.value=false])",
          message:
            'Use @dnd-kit instead of the native HTML5 draggable attribute. ' +
            'See components/block-editor/dnd-helpers.tsx for patterns. ' +
            'draggable={false} to suppress native drag is acceptable.',
        },
      ],
    },
  },

  // ---------------------------------------------------------------------------
  // Unreachable and vacuous code (Epic #603)
  // `@grafana/eslint-config` does not extend eslint:recommended, so none of
  // these ship by default. TypeScript's `noUnusedLocals` reports unused
  // bindings inside a dead branch but never the dead branch itself, and a
  // `@ts-expect-error` silences it entirely — so nothing else in the toolchain
  // catches unreachable code. All five are at zero violations repo-wide, and
  // `src/validation/dead-code-lint-config.test.ts` fails if a later config
  // block downgrades or shadows them.
  // ---------------------------------------------------------------------------
  {
    rules: {
      'no-unreachable': 'error',
      'no-unreachable-loop': 'error',
      'no-constant-condition': 'error',
      'no-dupe-else-if': 'error',
      'no-useless-return': 'error',
    },
  },

  // ---------------------------------------------------------------------------
  // Unused bindings (Epic #603)
  // `@grafana/eslint-config` turns this rule off in favour of TypeScript's
  // `noUnusedLocals`, which this repo does inherit. But that flag is a *locals*
  // flag: it is structurally blind to unused function parameters
  // (`noUnusedParameters` is a separate flag, unset in our config chain) and no
  // compiler flag at all reports an unused `catch` binding. A `@ts-expect-error`
  // also silences the compiler while leaving this rule intact. A leading
  // underscore is the escape hatch for a binding that must exist but is
  // deliberately unread; `ignoreRestSiblings` keeps omit-style destructures
  // (`const { drop, ...rest } = obj`) legal, since the sibling's only job is to
  // stay out of `rest`. `src/validation/unused-bindings-lint-config.test.ts`
  // fails if a later config block downgrades the rule at the probe's own path,
  // and separately resolves the effective severity for every file under `src/`
  // so a block that narrows the rule away from any other subtree fails too.
  // ---------------------------------------------------------------------------
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          args: 'after-used',
          argsIgnorePattern: '^_',
          caughtErrors: 'all',
          caughtErrorsIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
    },
  },

  // ---------------------------------------------------------------------------
  // Phase 5: Import boundary rules (Epic #603)
  // Encode the tier model as lint rules. Known violations have targeted
  // suppression comments referencing ALLOWED_*_VIOLATIONS in
  // architecture.test.ts. New violations are caught at editor time.
  // ---------------------------------------------------------------------------

  // Tier 0 (types/, constants/) — no imports from Tier 1+
  tierBoundaryConfig(
    ['types', 'constants'],
    [
      {
        regex: bannedDirRegex(TIER_1_PLUS),
        message:
          'Tier 0 (types/, constants/) must not import from higher tiers. ' +
          'These are foundational modules — move shared logic downward or define it here.',
      },
    ]
  ),

  // Tier 1 (lib/, security/, styles/, global-state/, utils/, validation/, recovery/, completion-records/) — no imports from Tier 2+
  tierBoundaryConfig(
    ['lib', 'security', 'styles', 'global-state', 'utils', 'validation', 'recovery', 'completion-records'],
    [
      {
        regex: bannedDirRegex(TIER_2_PLUS),
        message:
          'Tier 1 (lib/, security/, styles/, global-state/, utils/, validation/, recovery/, completion-records/) must not import from Tier 2+ modules. ' +
          'Move shared logic to types/ or lib/. See TIER_MAP in src/validation/import-graph.ts.',
      },
    ]
  ),

  // Tier 2 engines — no imports from Tier 3+ (vertical) or other engines (lateral)
  ...TIER_2_ENGINES.map((engine) => {
    const otherEngines = TIER_2_ENGINES.filter((e) => e !== engine);
    return tierBoundaryConfig(
      [engine],
      [
        {
          regex: bannedDirRegex(TIER_3_PLUS),
          message:
            'Tier 2 engines must not import from Tier 3-4 (integrations/, components/, pages/). ' +
            'Use dependency injection or move shared types downward. ' +
            'See ALLOWED_VERTICAL_VIOLATIONS in architecture.test.ts for documented exceptions.',
        },
        {
          regex: bannedDirRegex(otherEngines),
          message:
            'Tier 2 engines should not import from other Tier 2 engines. ' +
            'Extract shared types to types/ or lib/, or use dependency injection. ' +
            'See ALLOWED_LATERAL_VIOLATIONS in architecture.test.ts for documented exceptions.',
        },
      ]
    );
  }),

  // Tier 3 (integrations/) — no imports from Tier 4
  tierBoundaryConfig(
    ['integrations'],
    [
      {
        regex: bannedDirRegex(TIER_4),
        message:
          'Tier 3 (integrations/) must not import from Tier 4 (components/, pages/). ' +
          'Integrations must not depend on presentation-layer modules.',
      },
    ]
  ),

  // Tier 4 (components/, pages/) — no upward tier restrictions, but test-utils ban applies
  tierBoundaryConfig(['components', 'pages'], []),
]);
