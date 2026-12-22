import { createHash } from 'node:crypto';
import { parse } from '@babel/parser';
import type { ParserPlugin } from '@babel/parser';
import { SurveyError } from './breakin.ts';
import type { FunctionPlace, WayIn, WayInKind } from './breakin.ts';

/** The few things this file needs from any syntax node. */
type SyntaxNode = Readonly<Record<string, unknown> & { type: string; start: number; end: number }>;
type EnclosingFunction = WayIn['function'];
type Bug = Readonly<{ kind: WayInKind; start: number; original: string; replacement: string }>;

type Search = Readonly<{
  text: string;
  /** Left parts of string concatenations, such as `a + 1` in `a + 1 + 'px'`. */
  concatenations: Set<SyntaxNode>;
  found: Array<Bug & { function: EnclosingFunction }>;
  functions: FunctionPlace[];
}>;

const OPERATORS: Readonly<Record<string, readonly [kind: WayInKind, replacement: string]>> = {
  '===': ['comparison', '!=='],
  '!==': ['comparison', '==='],
  '<': ['comparison', '<='],
  '<=': ['comparison', '<'],
  '>': ['comparison', '>='],
  '>=': ['comparison', '>'],
  '&&': ['logic', '||'],
  '||': ['logic', '&&'],
  '+': ['arithmetic', '-'],
  '-': ['arithmetic', '+'],
};

/** TypeScript nodes that hold running code. Every other `TS…` node is a type or an enum. */
const TYPESCRIPT_WITH_CODE = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'TSInstantiationExpression',
  'TSExportAssignment',
  'TSModuleDeclaration',
  'TSModuleBlock',
  'TSParameterProperty',
]);

const FUNCTIONS = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'ObjectMethod',
  'ClassMethod',
  'ClassPrivateMethod',
]);

const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/;

/**
 * Lists every small bug that can be planted in the file, in the order of the
 * text. `suiteHash` stands for the tests: when they change, so do the keys.
 */
export function findWaysIn(file: string, text: string, suiteHash: string): WayIn[] {
  if (/\.d\.[cm]?ts$/.test(file)) return [];
  const fileHash = sha256(text);
  return searchIn(file, text)
    .found
    .toSorted((a, b) => a.start - b.start || a.original.length - b.original.length)
    .map((bug) => {
      const end = bug.start + bug.original.length;
      const key = sha256(JSON.stringify([file, fileHash, bug.start, end, bug.replacement, suiteHash]));
      return { ...bug, key, file, end, line: lineAt(text, bug.start), column: columnAt(text, bug.start) };
    });
}

/** Every function that has a name, the outer ones first. One without a name counts as part of the one around it. */
export function functionsIn(file: string, text: string): FunctionPlace[] {
  return searchIn(file, text).functions;
}

function searchIn(file: string, text: string): Search {
  const search: Search = { text, concatenations: new Set(), found: [], functions: [] };
  visit(parseFile(file, text), null, search);
  return search;
}

/**
 * Finds the same bug in a newer version of its file. Lines are counted from the
 * start of the function, because code added above it moves them all. The same
 * place in the function is the same bug. Without one, the nearest line wins, and
 * the answer is undefined rather than a guess between two equally good matches.
 */
export function findAgain(wayIn: WayIn, text: string, suiteHash: string): WayIn | undefined {
  const matches = findWaysIn(wayIn.file, text, suiteHash).filter(
    (match) =>
      match.function?.name === wayIn.function?.name &&
      match.kind === wayIn.kind &&
      match.original === wayIn.original &&
      match.replacement === wayIn.replacement,
  );
  // Two classes can each have a method of this name, so the nearest function comes first.
  const inFunction = nearest(matches, startOfFunction(wayIn), startOfFunction);
  const left = nearest(inFunction, lineInFunction(wayIn), lineInFunction);
  // On another line the column still tells apart two operators that moved together.
  const sameColumn = left.filter((match) => match.column === wayIn.column);
  const best = sameColumn.length === 1 ? sameColumn : left;
  return best.length === 1 ? best[0] : undefined;
}

function nearest(waysIn: readonly WayIn[], line: number, lineOf: (wayIn: WayIn) => number): WayIn[] {
  const distance = (wayIn: WayIn): number => Math.abs(lineOf(wayIn) - line);
  const shortest = Math.min(...waysIn.map(distance));
  return waysIn.filter((wayIn) => distance(wayIn) === shortest);
}

function startOfFunction(wayIn: WayIn): number {
  return wayIn.function?.startLine ?? 0;
}

function lineInFunction(wayIn: WayIn): number {
  return wayIn.line - startOfFunction(wayIn);
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function lineAt(text: string, offset: number): number {
  return text.slice(0, offset).split(LINE_BREAK).length;
}

function columnAt(text: string, offset: number): number {
  return (text.slice(0, offset).split(LINE_BREAK).at(-1) ?? '').length + 1;
}

function parseFile(file: string, text: string): SyntaxNode {
  try {
    const { program } = parse(text, {
      sourceType: /\.m[jt]s$/.test(file) ? 'module' : 'unambiguous',
      allowReturnOutsideFunction: true,
      plugins: pluginsFor(file),
    });
    return program as unknown as SyntaxNode;
  } catch (error) {
    const problem = error instanceof Error ? error.message : String(error);
    throw new SurveyError(`${file} cannot be parsed: ${problem}`, { cause: error });
  }
}

function pluginsFor(file: string): ParserPlugin[] {
  if (file.endsWith('.tsx')) return ['typescript', 'jsx', 'decorators-legacy'];
  return /\.[cm]?ts$/.test(file) ? ['typescript', 'decorators-legacy'] : ['jsx'];
}

function visit(node: SyntaxNode, enclosing: EnclosingFunction, search: Search, givenName?: string): void {
  if (isSkipped(node)) return;
  const inside = FUNCTIONS.has(node.type) ? describeFunction(node, enclosing, search.text, givenName) : enclosing;
  if (inside !== null && inside !== enclosing) search.functions.push(inside);
  const bug = bugAt(node, search);
  if (bug !== undefined) search.found.push({ ...bug, function: inside });
  const name = nameGivenBy(node, search.text);
  for (const child of childrenOf(node)) visit(child, inside, search, name);
}

function isSkipped(node: SyntaxNode): boolean {
  if (node.type === 'ImportDeclaration' || node['declare'] === true) return true;
  return node.type.startsWith('TS') && !TYPESCRIPT_WITH_CODE.has(node.type);
}

function childrenOf(node: SyntaxNode): SyntaxNode[] {
  return Object.values(node).flat().filter(isNode);
}

function isNode(value: unknown): value is SyntaxNode {
  return typeof value === 'object' && value !== null && 'type' in value && 'start' in value;
}

/** A callback without a name counts as part of the named function around it. */
function describeFunction(
  node: SyntaxNode,
  enclosing: EnclosingFunction,
  text: string,
  givenName: string | undefined,
): EnclosingFunction {
  const name = nameOf(node['id'], text) ?? nameOf(node['key'], text) ?? givenName;
  if (name === undefined && enclosing !== null) return enclosing;
  return { name: name ?? '(anonymous)', startLine: lineAt(text, node.start), endLine: lineAt(text, node.end) };
}

/** The name a function gets from the place it is written in, as in `const name = () => …`. */
function nameGivenBy(node: SyntaxNode, text: string): string | undefined {
  switch (node.type) {
    case 'VariableDeclarator':
      return nameOf(node['id'], text);
    case 'ObjectProperty':
    case 'ClassProperty':
    case 'ClassPrivateProperty':
      return nameOf(node['key'], text);
    case 'AssignmentExpression':
      return nameOf(node['left'], text);
    default:
      return undefined;
  }
}

function nameOf(node: unknown, text: string): string | undefined {
  if (!isNode(node)) return undefined;
  const named = node.type === 'MemberExpression' && isNode(node['property']) ? node['property'] : node;
  return text.slice(named.start, named.end);
}

function bugAt(node: SyntaxNode, search: Search): Bug | undefined {
  const { text } = search;
  switch (node.type) {
    case 'BinaryExpression':
    case 'LogicalExpression':
      return node['operator'] === '+' && !isAddition(node, search) ? undefined : swapOperator(node, text);
    case 'BooleanLiteral':
      return { kind: 'boolean', start: node.start, original: String(node['value']), replacement: String(!node['value']) };
    case 'NumericLiteral':
      return addOne(node, text);
    case 'IfStatement':
      return negate(node['test'] as SyntaxNode, text);
    default:
      return undefined;
  }
}

function swapOperator(node: SyntaxNode, text: string): Bug | undefined {
  const original = String(node['operator']);
  const operator = Object.hasOwn(OPERATORS, original) ? OPERATORS[original] : undefined;
  if (operator === undefined) return undefined;
  const [kind, swapped] = operator;
  // Between the two sides there can also be white space, comments and closing brackets.
  const gap = /(?:[\s)]|\/\*[\s\S]*?\*\/|\/\/.*)*/y;
  gap.lastIndex = (node['left'] as SyntaxNode).end;
  gap.test(text);
  const start = gap.lastIndex;
  // `a+-b` must become `a- -b`, because `a--b` does not parse.
  const replacement = kind === 'arithmetic' && text[start + 1] === swapped ? `${swapped} ` : swapped;
  return { kind, start, original, replacement };
}

function addOne(node: SyntaxNode, text: string): Bug | undefined {
  const value = Number(node['value']);
  // Beyond the safe integers, one more can be the same number.
  if (value + 1 === value) return undefined;
  // `1..toFixed()` must become `(2).toFixed()`, because `2.toFixed()` does not parse.
  const replacement = text[node.end] === '.' ? `(${value + 1})` : String(value + 1);
  return { kind: 'number', start: node.start, original: text.slice(node.start, node.end), replacement };
}

/** Leaves out conditions where swapping the operator or the literal plants the very same bug. */
function negate(test: SyntaxNode, text: string): Bug | undefined {
  const sameAsSwap = test['operator'] === '===' || test['operator'] === '!==' || test.type === 'BooleanLiteral';
  if (sameAsSwap) return undefined;
  const original = text.slice(test.start, test.end);
  return { kind: 'negated-if', start: test.start, original, replacement: `!(${original})` };
}

/**
 * Without types, `a + b` may join two strings. It counts as arithmetic only
 * when one side is plainly a number and nothing in the chain is plainly text.
 */
function isAddition(node: SyntaxNode, search: Search): boolean {
  const left = unwrap(node['left']);
  if (search.concatenations.has(node) || isText(node)) {
    if (left?.['operator'] === '+') search.concatenations.add(left);
    return false;
  }
  return isNumber(node);
}

/** Looks through type assertions, which do not change the value. */
function unwrap(value: unknown): SyntaxNode | undefined {
  if (!isNode(value)) return undefined;
  return value.type.startsWith('TS') ? unwrap(value['expression']) : value;
}

const NUMBER_OPERATORS = new Set(['-', '*', '/', '%', '**', '|', '&', '^', '<<', '>>', '>>>']);
const NUMBER_PROPERTIES = new Set(['length', 'size', 'lastIndex']);
const NUMBER_CALLS =
  /^(?:Number|parseInt|parseFloat|Math\.\w+|Number\.parse\w+|Date\.now|.*\.(?:indexOf|lastIndexOf|charCodeAt|codePointAt|getTime))$/s;
const TEXT_CALLS =
  /^(?:String|.*\.(?:toString|join|toUpperCase|toLowerCase|trim|trimStart|trimEnd|padStart|padEnd|repeat|charAt|replace|replaceAll|substring|toFixed))$/s;

function isNumber(value: unknown): boolean {
  const node = unwrap(value);
  switch (node?.type) {
    case 'NumericLiteral':
    case 'UpdateExpression':
      return true;
    case 'UnaryExpression':
      return ['-', '+', '~'].includes(String(node['operator']));
    case 'BinaryExpression':
      if (node['operator'] === '+') return isNumber(node['left']) || isNumber(node['right']);
      return NUMBER_OPERATORS.has(String(node['operator']));
    case 'MemberExpression':
    case 'OptionalMemberExpression':
      return node['computed'] !== true && NUMBER_PROPERTIES.has(identifier(node['property']));
    case 'CallExpression':
      return NUMBER_CALLS.test(calleeName(node['callee']));
    default:
      return false;
  }
}

function isText(value: unknown): boolean {
  const node = unwrap(value);
  switch (node?.type) {
    case 'StringLiteral':
    case 'TemplateLiteral':
      return true;
    case 'UnaryExpression':
      return node['operator'] === 'typeof';
    case 'BinaryExpression':
      return node['operator'] === '+' && (isText(node['left']) || isText(node['right']));
    case 'LogicalExpression':
      return isText(node['left']) || isText(node['right']);
    case 'ConditionalExpression':
      return isText(node['consequent']) || isText(node['alternate']);
    case 'CallExpression':
      return TEXT_CALLS.test(calleeName(node['callee']));
    default:
      return false;
  }
}

function identifier(node: unknown): string {
  return isNode(node) && node.type === 'Identifier' ? String(node['name']) : '';
}

/** `Math.max` for a plain pair of names, `.indexOf` for a method of anything else. */
function calleeName(callee: unknown): string {
  if (!isNode(callee)) return '';
  if (callee.type !== 'MemberExpression') return identifier(callee);
  return `${identifier(callee['object'])}.${identifier(callee['property'])}`;
}
