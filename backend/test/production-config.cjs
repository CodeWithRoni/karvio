const fs=require('node:fs'),assert=require('node:assert/strict');
const YAML=require('../../frontend/node_modules/yaml');
const config=YAML.parse(fs.readFileSync('.github/workflows/deploy.yml','utf8'));
assert.deepEqual(config.jobs['build-and-test'].needs,['backend-checks','browser-checks']);
assert.deepEqual(config.jobs['deploy-backend'].needs,'build-and-test');
assert.deepEqual(config.jobs['publish-frontend'].needs,['build-and-test','deploy-backend']);
const steps=config.jobs['deploy-backend'].steps;
const at=name=>steps.findIndex(s=>s.name===name);
assert.ok(at('Apply tested migrations before Edge deployment')<at('Deploy karvio-api'));
assert.ok(at('Deploy karvio-api')<at('Verify exact backend revision'));
assert.match(steps[at('Verify exact backend revision')].run,/buildId/);
assert.match(steps[at('Require deploy credentials')].run,/exit 1/);
assert.equal(config.concurrency['cancel-in-progress'],false);
assert.ok(!config.jobs['build-and-test'].steps.some(s=>s.run?.includes('git push')));
const version=JSON.parse(fs.readFileSync('frontend/package.json')).version;
assert.ok(fs.readFileSync('backend/engine.js','utf8').includes("var APP_VERSION = '"+version+"';"));
assert.ok(!fs.readFileSync('supabase/functions/karvio-api/index.ts','utf8').includes('x-forwarded-for'));
assert.ok(!fs.existsSync('backend/parts/01_core.gs'));
// Buffer is not a global in the Supabase Edge runtime: every function module that uses it imports it.
for(const f of fs.readdirSync('supabase/functions/karvio-api').filter(n=>/\.(mjs|ts)$/.test(n))){const t=fs.readFileSync('supabase/functions/karvio-api/'+f,'utf8');if(/\bBuffer\./.test(t))assert.match(t,/from 'node:buffer'/,f+' uses Buffer without importing it');}
console.log('Production configuration passed: gated deploy graph, exact build identity, header-independent limiting and canonical backend.');
