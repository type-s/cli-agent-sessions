import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    errors.push(`无法解析 ${file}: ${error.message}`);
    return {};
  }
}

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, files);
    } else if (
      entry.name.endsWith('.ts') &&
      entry.name !== 'smoke.ts' &&
      entry.name !== 'selftest.ts'
    ) {
      files.push(full);
    }
  }
  return files;
}

function collectRuntimeKeys() {
  const keys = new Set();
  for (const file of walk(path.join(root, 'src'))) {
    const source = fs.readFileSync(file, 'utf8');
    const sourceFile = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS
    );
    const visit = (node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 't'
      ) {
        const arg = node.arguments[0];
        if (
          arg &&
          (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))
        ) {
          keys.add(arg.text);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return keys;
}

function compareKeys(label, actual, expected) {
  const missing = [...actual].filter((key) => !(key in expected));
  if (missing.length > 0) {
    errors.push(`${label} 缺少 ${missing.length} 个 key:\n${missing.join('\n')}`);
  }
  return missing.length;
}

const runtimeKeys = collectRuntimeKeys();
const zhBundle = readJson(
  path.join(root, 'l10n', 'bundle.l10n.zh-cn.json')
);
const enBundle = readJson(path.join(root, 'l10n', 'bundle.l10n.json'));

compareKeys('l10n/bundle.l10n.json', runtimeKeys, enBundle);
compareKeys('l10n/bundle.l10n.zh-cn.json', runtimeKeys, zhBundle);

for (const [key, value] of Object.entries(zhBundle)) {
  if (typeof value !== 'string' || !value.trim()) {
    errors.push(`中文翻译为空: ${key}`);
  }
}

const packageText = fs.readFileSync(path.join(root, 'package.json'), 'utf8');
const manifestKeys = new Set(
  [...packageText.matchAll(/%([^%]+)%/g)].map((match) => match[1])
);
const nlsEn = readJson(path.join(root, 'package.nls.json'));
const nlsZh = readJson(path.join(root, 'package.nls.zh-cn.json'));
compareKeys('package.nls.json', manifestKeys, nlsEn);
compareKeys('package.nls.zh-cn.json', manifestKeys, nlsZh);

const extraRuntime = Object.keys(zhBundle).filter(
  (key) => !runtimeKeys.has(key)
);
if (extraRuntime.length > 0) {
  console.warn(
    `提示：zh-cn bundle 中有 ${extraRuntime.length} 个未使用的 key：${extraRuntime.join(', ')}`
  );
}

if (errors.length > 0) {
  console.error('l10n 校验失败：');
  for (const error of errors) console.error(`- ${error}`);
  process.exitCode = 1;
} else {
  console.log(
    `l10n 校验通过：${runtimeKeys.size} 个运行时文案，${manifestKeys.size} 个清单文案。`
  );
}
