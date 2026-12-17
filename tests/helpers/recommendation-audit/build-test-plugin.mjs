import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(process.argv[2]);
mkdirSync(root, { mode: 0o700 });
for (const file of [
  'src',
  '.config',
  'package.json',
  'tsconfig.json',
  'webpack.config.ts',
  'README.md',
  'LICENSE',
  'CHANGELOG.md',
  'scripts/mermaid',
]) {
  cpSync(file, join(root, file), { recursive: true });
}
symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'dir');

function substitute(file, input, value) {
  const path = join(root, 'src', file);
  const source = readFileSync(path, 'utf8');
  if (source.split(input).length !== 2) {
    throw new Error('Expected exactly one input in ' + file);
  }
  writeFileSync(
    path,
    source.replace(input, () => value)
  );
}

const version = 'config.bootData?.settings?.buildInfo?.versionString';
substitute('lib/platform.ts', version, '(window.__audit?.version ?? ' + version + ')');
substitute(
  'lib/recommender-context.ts',
  'window.location.hostname',
  '(window.__audit?.host ?? window.location.hostname)'
);

// Feed the same interaction as a panel selection to the plugin's own listener only.
substitute(
  'lib/context-event-bus.ts',
  'echoSrv.addBackend({',
  `
 const register = backend => {
   echoSrv.addBackend(backend);
   if(window.__audit?.chart){
     backend.addEvent({type:'interaction',payload:{
       interactionName:'dashboards_panel_plugin_picker_clicked',
       properties:{item:'select_panel_plugin',plugin_id:window.__audit.chart}
     }});
   }
 };
 register({`
);

// Reuse both bundled welcome guides only during the edition probe.
const index = "require('../bundled-interactives/index.json')";
substitute(
  'context-engine/context.service.ts',
  index,
  `window.__audit?.control
 ? {interactives: ${index}.interactives.filter(item=>['welcome-to-grafana','welcome-to-grafana-cloud'].includes(item.id)).map(item=>({...item,url:'/dashboards'}))}
 : ${index}`
);
// The two edition-specific XY links have identical titles.
substitute('components/SidebarHub/GuideRow.tsx', '<li>', '<li data-audit-key={guide.key}>');
substitute(
  'components/SidebarHub/FeaturedGuide.tsx',
  'title={guide.title}',
  'title={guide.title} titleTestId={"audit-key:"+guide.key}'
);
substitute(
  'context-engine/context.service.ts',
  'const currentPath = location.pathname;',
  'const currentPath = window.__audit?.simulatedPath ?? location.pathname;'
);
substitute(
  'context-engine/context.service.ts',
  'fetchDataSources()',
  '(window.__audit?.sourceTypes?.map(type=>({type})) ?? fetchDataSources())'
);
execFileSync('npm', ['run', 'build'], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...process.env,
    FARO_SOURCEMAP_API_KEY: '',
    npm_config_offline: 'true',
  },
});
for (const arch of ['arm64', 'amd64']) {
  const file = 'dist/gpx_grafana-pathfinder-app_linux_' + arch;
  cpSync(file, join(root, file));
}
