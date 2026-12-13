'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { outputs, strip, LANGS, PAGES } = require('../scripts/build.cjs');

const files = outputs();
const pages = Object.keys(PAGES).flatMap(page => LANGS.map(lang => ({ page, lang, name: (lang === 'en' ? '' : lang + '/') + page })));

test('every page and language is generated', () => {
  for (const { name } of pages) assert.ok(files[name], name);
  assert.ok(files['sitemap.xml'] && files['robots.txt']);
});

test('each page holds only its own language', () => {
  for (const { name, lang } of pages) {
    const html = files[name];
    assert.match(html, new RegExp(`<html lang="${lang}"`), name);
    for (const other of LANGS.filter(l => l !== lang)) assert.ok(!html.includes(`data-l="${other}"`), `${name} contains ${other}`);
    assert.ok(!html.includes('lang.js'), `${name} still loads lang.js`);
  }
});

test('canonical and hreflang links point at every language', () => {
  for (const { name, page, lang } of pages) {
    const html = files[name];
    const self = 'https://rusttalk.com/' + (lang === 'en' ? '' : lang + '/') + PAGES[page].path;
    assert.ok(html.includes(`<link rel="canonical" href="${self}">`), name);
    for (const l of [...LANGS, 'x-default']) assert.match(html, new RegExp(`<link rel="alternate" hreflang="${l}" href="https://rusttalk.com/`), `${name} ${l}`);
    assert.equal((html.match(/class="on" aria-current="page"/g) || []).length, 1, name);
  }
});

test('pages under a language folder load shared files from the root', () => {
  for (const { name, lang } of pages.filter(p => p.lang !== 'en')) {
    const html = files[name];
    assert.ok(!/\b(?:href|src)="(?:img\/|favicon\.svg|legal\.css|impressum\.html|datenschutz\.html)/.test(html), name);
  }
});

test('strip removes nested elements of other languages and keeps the rest', () => {
  const src = '<p>\n  <span data-l="en">A <span>x</span></span><span data-l="de">B <span>y</span></span>\n  <p data-l="de">gone</p>\n</p>\n';
  assert.equal(strip(src, 'en'), '<p>\n  <span data-l="en">A <span>x</span></span>\n</p>\n');
  assert.throws(() => strip('<p data-l="de">open', 'en'));
});

test('every inline script is allowed by its own hash, nothing else runs', () => {
  const crypto = require('node:crypto');
  for (const { name } of pages) {
    const html = files[name];
    const policy = (html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/) || [])[1];
    assert.ok(policy, name + ' has a CSP');
    assert.ok(html.indexOf('http-equiv="Content-Security-Policy"') < html.indexOf('<script'), name + ' CSP comes first');
    const scriptSrc = policy.split('; ').find(d => d.startsWith('script-src '));
    assert.ok(!/unsafe|'self'|https?:/.test(scriptSrc), name + ' script-src only hashes');
    assert.ok(policy.includes("connect-src 'self'") && policy.includes("default-src 'none'"), name);
    for (const m of html.matchAll(/<script(?: id="[a-z-]+")?>([\s\S]*?)<\/script>/g)) {
      const hash = "'sha256-" + crypto.createHash('sha256').update(m[1], 'utf8').digest('base64') + "'";
      assert.ok(scriptSrc.includes(hash), name + ' script allowed');
    }
    assert.ok(!/<script[^>]*\ssrc=/.test(html), name + ' loads no script file');
    const styleSrc = policy.split('; ').find(d => d.startsWith('style-src '));
    for (const m of html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)) {
      const file = m[1].replace(/^(\.\.\/)?/, '').split('?')[0];
      assert.ok(/^[a-z0-9-]+\.css$/.test(file), name + ' stylesheet is a local file: ' + m[1]);
      assert.ok(require('node:fs').existsSync(require('node:path').join(__dirname, '..', file)), file + ' exists');
      assert.ok(styleSrc.split(' ').includes("'self'"), name + ' CSP allows its stylesheet');
    }
  }
});

test('screenshots offer WebP with the PNG as fallback, also under language folders', () => {
  const fs = require('node:fs');
  for (const { name, lang, page } of pages.filter(p => p.page === 'index.html')) {
    const html = files[name], up = lang === 'en' ? '' : '../';
    const sets = [...html.matchAll(/<source type="image\/webp" srcset="([^"]+)"/g)].map(m => m[1]);
    assert.equal(sets.length, 5, name);
    for (const set of sets) for (const c of set.split(', ')) {
      const file = c.split(' ')[0];
      assert.ok(file.startsWith(up + 'img/'), name + ' ' + file);
      assert.ok(fs.existsSync(require('node:path').join(__dirname, '..', file.replace(/^\.\.\//, ''))), file + ' exists');
    }
    assert.equal((html.match(/fetchpriority="high"/g) || []).length, 1, name + ' hero first');
  }
});

test('every download link points at a known release asset', () => {
  const known = new Set(['RustTalk-windows-x86_64.exe', 'RustTalk-windows-aarch64.exe', 'RustTalk-macos-universal.dmg',
    'RustTalk-android-arm64.apk', 'RustTalk-ios-unsigned.ipa',
    ...['x86_64', 'aarch64'].flatMap(a => ['AppImage', 'deb', 'rpm', 'pkg.tar.zst'].map(e => `RustTalk-linux-${a}.${e}`))]);
  const prefix = 'https://github.com/rusttalkcrew/rusttalk-next/releases/latest/download/';
  for (const { name } of pages.filter(p => p.page === 'index.html')) {
    const links = [...files[name].matchAll(/href="([^"]*\/releases\/latest\/download\/[^"]*)"/g)].map(m => m[1]);
    assert.ok(links.length > 20, name);
    for (const link of links) assert.ok(link.startsWith(prefix) && known.has(link.slice(prefix.length)), `${name} ${link}`);
    for (const file of known) assert.ok(links.includes(prefix + file), `${name} offers ${file}`);
  }
});

test('each Linux format menu lists every file with its distro and a translated label', () => {
  const formats = { deb: 'Ubuntu / Debian', rpm: 'Fedora / openSUSE', arch: 'Arch', appimage: '' };
  for (const { name } of pages.filter(p => p.page === 'index.html')) {
    const html = files[name];
    const splits = [...html.matchAll(/<div class="split [^"]+"[^>]*>([\s\S]*?)<\/details><\/div>/g)].map(m => m[1]);
    assert.equal(splits.length, 3, name + ' hero, get started and download card');
    for (const split of splits) {
      assert.match(split, /<summary class="btn primary">[\s\S]*<span class="sr" data-l="\w\w">[^<]+<\/span><\/summary>/, name);
      for (const arch of ['x86_64', 'aarch64']) for (const [fmt, label] of Object.entries(formats)) {
        const m = split.match(new RegExp(`<a href="[^"]+" data-fmt="${fmt}" data-arch="${arch}">([\\s\\S]*?)</a>`));
        assert.ok(m, `${name} ${fmt} ${arch}`);
        if (label) assert.ok(m[1].startsWith(label + '<span class="sr">'), `${name} ${fmt} label`);
        assert.ok(m[1].includes(`<span class="sr"> (${arch === 'x86_64' ? 'x86_64' : 'ARM64'})</span>`), `${name} ${fmt} ${arch} names its architecture`);
      }
    }
  }
});

test('the Linux card gives an install command and the minimum versions', () => {
  for (const { name } of pages.filter(p => p.page === 'index.html')) {
    const html = files[name];
    for (const cmd of ['sudo apt install ./RustTalk-linux-x86_64.deb', 'sudo dnf install ./RustTalk-linux-x86_64.rpm',
      'sudo zypper install --allow-unsigned-rpm ./RustTalk-linux-x86_64.rpm', 'sudo pacman -U ./RustTalk-linux-x86_64.pkg.tar.zst',
      'chmod +x RustTalk-linux-x86_64.AppImage']) assert.ok(html.includes(`<code>${cmd}</code>`), `${name} ${cmd}`);
    for (const v of ['glibc 2.39', 'Ubuntu 24.04', 'Debian 13', 'Fedora 40', 'Leap 16', 'Tumbleweed']) assert.ok(html.includes(v), `${name} ${v}`);
  }
});
