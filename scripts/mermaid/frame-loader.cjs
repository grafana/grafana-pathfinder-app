const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');

module.exports = function buildMermaidFrame(template) {
  const runtimePath = require.resolve('mermaid/dist/mermaid.min.js');
  this.addDependency(runtimePath);
  const runtime = readFileSync(runtimePath, 'utf8').replace(/<\/script/gi, '<\\/script');
  const html = template.replace('/* MERMAID_RUNTIME */', () => runtime).replace(/\r\n?/g, '\n');
  const script = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));
  const digest = createHash('sha256').update(script).digest('base64');
  return html.replace('sha256-MERMAID_HASH', () => `sha256-${digest}`);
};
