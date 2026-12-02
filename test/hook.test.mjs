import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const hook = fileURLToPath(new URL('../hooks/pre-command', import.meta.url));
const fixture = name => ({name, services:{sample:{image:'postgres:17',
  volumes:[{type:'volume',source:'store',target:'/synthetic/data'}]}}, volumes:{store:{name:`${name}_store`}}});

function workspace(t) {
  const dir=mkdtempSync(join(tmpdir(),'motsell-bk-test-'));
  t.after(()=>rmSync(dir,{recursive:true}));
  const root=join(dir,'checkout');mkdirSync(root);
  const put=(name,value)=>writeFileSync(join(root,name),JSON.stringify(value));
  put('source.json',fixture('source-demo'));put('destination.json',fixture('source-demo'));
  const run=(overrides={})=>spawnSync(process.execPath,[hook],{
    env:{BUILDKITE_BUILD_CHECKOUT_PATH:root,BUILDKITE_PLUGIN_COMPOSE_CHECK_SOURCE:'source.json',
      BUILDKITE_PLUGIN_COMPOSE_CHECK_DESTINATION:'destination.json',...overrides},
    cwd:dir, encoding:'utf8', timeout:20000
  });
  return {dir,root,put,run};
}

test('matching inputs pass; the report still requires manual review', t=>{
  const {run}=workspace(t), r=run();
  assert.equal(r.status,0);assert.equal(r.stderr,'');assert.match(r.stdout,/review/i);
});

test('a changed physical volume name stops the step without exposing names',t=>{
  const {dir,put,run}=workspace(t);put('destination.json',fixture('destination-demo'));
  const r=run();assert.equal(r.status,1);assert.equal(r.stderr,'');
  assert.match(r.stdout,/volume/i);assert(!r.stdout.includes('source-demo'));
  assert(!r.stdout.includes('destination-demo'));assert(!r.stdout.includes(dir));
});

test('invalid JSON fails closed without printing raw contents',t=>{
  const {root,run}=workspace(t);writeFileSync(join(root,'destination.json'),'synthetic-private-value');
  const r=run();assert.equal(r.status,2);assert.equal(r.stdout,'');
  assert.match(r.stderr,/CHECK_FAILED/);assert(!r.stderr.includes('synthetic-private-value'));
});

test('explicit checkout-relative paths are required',t=>{
  const {root,run}=workspace(t);
  for (const value of ['', '../source.json', join(root,'source.json'), 'https://example.invalid/input.json', 'missing.json', '.']) {
    const r=run({BUILDKITE_PLUGIN_COMPOSE_CHECK_SOURCE:value});
    assert.equal(r.status,2);assert.equal(r.stdout,'');assert.match(r.stderr,/INPUT_INVALID/);
  }
  assert.equal(run({BUILDKITE_BUILD_CHECKOUT_PATH:'.'}).status,2);
});

test('final and parent symlink components are rejected',t=>{
  const {dir,root,run}=workspace(t);
  writeFileSync(join(dir,'outside.json'),JSON.stringify(fixture('outside-demo')));
  symlinkSync(join(dir,'outside.json'),join(root,'link.json'));
  symlinkSync(dir,join(root,'parent-link'));
  for (const name of ['link.json','parent-link/outside.json']) {
    const r=run({BUILDKITE_PLUGIN_COMPOSE_CHECK_DESTINATION:name});
    assert.equal(r.status,2);assert.equal(r.stdout,'');assert.match(r.stderr,/INPUT_INVALID/);
  }
});

test('a literal relative filename with spaces is handled without a shell',t=>{
  const {put,run}=workspace(t);put('source with spaces.json',fixture('source-demo'));
  const r=run({BUILDKITE_PLUGIN_COMPOSE_CHECK_SOURCE:'source with spaces.json'});
  assert.equal(r.status,0);assert.equal(r.stderr,'');
});

test('the existing input-size limit is preserved',t=>{
  const {root,run}=workspace(t);writeFileSync(join(root,'source.json'),' '.repeat(250001));
  const r=run();assert.equal(r.status,2);assert.equal(r.stdout,'');assert.match(r.stderr,/CHECK_FAILED/);
});
