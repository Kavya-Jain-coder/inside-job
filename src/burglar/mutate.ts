import { createHash } from 'node:crypto';
import { parse } from '@babel/parser';
import type { ParserPlugin } from '@babel/parser';
import { LEFT_OUT, SurveyError } from './breakin.ts';
import type { FunctionPlace, WayIn, WayInKind } from './breakin.ts';

/** The few things this file needs from any syntax node. */
type SyntaxNode = Readonly<Record<string, unknown> & { type: string; start: number; end: number }>;
type EnclosingFunction = WayIn['function'];
type Bug = Readonly<{ kind: WayInKind; start: number; original: string; replacement: string }>;

type Search = Readonly<{
  text: string;
  /** Left parts of string concatenations, such as `a + 1` in `a + 1 + 'px'`. */
  concatenations: Set<SyntaxNode>;
  /** A `!` or a `return` whose bug would change nothing, or would be the same as another one. */
  exempt: Set<SyntaxNode>;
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
  const bugs = searchIn(file, text).found.toSorted(
    (a, b) => a.start - b.start || a.original.length - b.original.length,
  );
  const twins = Map.groupBy(bugs, changeOf);
  return bugs.map((bug) => {
    const end = bug.start + bug.original.length;
    const key = sha256(JSON.stringify([file, fileHash, bug.start, end, bug.replacement, suiteHash]));
    const alike = twins.get(changeOf(bug)) ?? [bug];
    const twin = { number: alike.indexOf(bug) + 1, of: alike.length };
    return { ...bug, key, file, end, line: lineAt(text, bug.start), column: columnAt(text, bug.start), twin };
  });
}

/** The same for bugs that change the same code in the same way, in functions of the same name. */
function changeOf({ function: place, kind, original, replacement }: Bug & Pick<WayIn, 'function'>): string {
  return JSON.stringify([place?.name, kind, original, replacement]);
}

/** Every function that has a name, the outer ones first. One without a name counts as part of the one around it. */
export function functionsIn(file: string, text: string): FunctionPlace[] {
  return searchIn(file, text).functions;
}

function searchIn(file: string, text: string): Search {
  const search: Search = { text, concatenations: new Set(), exempt: new Set(), found: [], functions: [] };
  visit(parseFile(file, text), null, search);
  return search;
}

/**
 * Finds the same bug in a newer version of its file. While there are as many bugs
 * like it as before, their order tells them apart, however far the code moved.
 * Otherwise lines are counted from the start of the function, because code added
 * above it moves them all. The same place in the function is the same bug. Without
 * one, the nearest line wins, and the answer is undefined rather than a guess
 * between two equally good matches.
 */
export function findAgain(wayIn: WayIn, text: string, suiteHash: string): WayIn | undefined {
  const change = changeOf(wayIn);
  const matches = findWaysIn(wayIn.file, text, suiteHash).filter((match) => changeOf(match) === change);
  if (matches.length === wayIn.twin?.of) return matches[wayIn.twin.number - 1];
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
  for (const exempt of exemptBelow(node)) search.exempt.add(exempt);
  const bug = bugAt(node, search);
  if (bug !== undefined) search.found.push({ ...bug, function: inside });
  const name = nameGivenBy(node, search.text);
  for (const child of childrenOf(node)) visit(child, inside, search, name);
}

/** The nodes right below this one that get no bug of their own. */
function exemptBelow(node: SyntaxNode): SyntaxNode[] {
  if (FUNCTIONS.has(node.type)) return lastReturns(node['body']);
  switch (node.type) {
    // `negated-if` plants the same bug.
    case 'IfStatement':
      return [node['test']].filter(isNode);
    // Nothing reads the value, as in `!function () {}()`.
    case 'ExpressionStatement':
      return [node['expression']].filter(isNode);
    // Either half of `!!x` leaves `!x`.
    case 'UnaryExpression':
      return node['operator'] === '!' ? [node['argument']].filter(isNode) : [];
    default:
      return [];
  }
}

/** Every `return` without a value after which the function would end anyway. */
function lastReturns(statement: unknown): SyntaxNode[] {
  if (!isNode(statement)) return [];
  switch (statement.type) {
    case 'ReturnStatement':
      return isNode(statement['argument']) ? [] : [statement];
    case 'BlockStatement':
      return lastReturns((statement['body'] as unknown[]).at(-1));
    case 'IfStatement':
      return [...lastReturns(statement['consequent']), ...lastReturns(statement['alternate'])];
    default:
      return [];
  }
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
    case 'ConditionalExpression':
      return swapBranches(node, text);
    case 'UnaryExpression':
      return search.exempt.has(node) ? undefined : dropNot(node, text);
    case 'UpdateExpression':
      return turnStep(node, text);
    case 'AssignmentExpression':
      return node['operator'] === '+=' ? forgetOldValue(node, text) : undefined;
    case 'ExpressionStatement':
      return doesSomething(node['expression'], text) ? leaveOut(node, text) : undefined;
    case 'ReturnStatement':
      return search.exempt.has(node) ? undefined : leaveOut(node, text);
    case 'ContinueStatement':
    case 'BreakStatement':
      return leaveOut(node, text);
    default:
      return undefined;
  }
}

function leaveOut(node: SyntaxNode, text: string): Bug {
  return { kind: 'skipped-line', start: node.start, original: text.slice(node.start, node.end), replacement: LEFT_OUT };
}

const EXPORTS = /^(?:module\s*\.\s*)?exports(?![\w$])/;

/** A call, an assignment or a step. Without `super()` or its exports a file is broken for everyone, so no test is needed. */
function doesSomething(expression: unknown, text: string): boolean {
  if (!isNode(expression)) return false;
  switch (expression.type) {
    case 'AwaitExpression':
      return doesSomething(expression['argument'], text);
    case 'CallExpression':
    case 'OptionalCallExpression':
      return (expression['callee'] as SyntaxNode).type !== 'Super';
    case 'AssignmentExpression':
      return !writesExports(expression, text);
    case 'UpdateExpression':
      return true;
    default:
      return false;
  }
}

/** Also true for `parse = module.exports = …`. */
function writesExports(value: unknown, text: string): boolean {
  if (!isNode(value) || value.type !== 'AssignmentExpression') return false;
  const target = value['left'] as SyntaxNode;
  return EXPORTS.test(text.slice(target.start, target.end)) || writesExports(value['right'], text);
}

/** Leaves out conditions where another kind turns the condition around, which is the very same bug. */
function swapBranches(node: SyntaxNode, text: string): Bug | undefined {
  const test = node['test'] as SyntaxNode;
  if (isNot(test) || isTurnedBySwap(test)) return undefined;
  const consequent = node['consequent'] as SyntaxNode;
  const firstStart = afterSpace(operatorAfter(test, text) + 1, text);
  const firstEnd = afterBrackets(consequent, text);
  const secondStart = afterSpace(operatorAfter(consequent, text) + 1, text);
  const [first, second] = [text.slice(firstStart, firstEnd), text.slice(secondStart, node.end)];
  if (first === second) return undefined;
  const replacement = text.slice(node.start, firstStart) + second + text.slice(firstEnd, secondStart) + first;
  return { kind: 'swapped-branches', start: node.start, original: text.slice(node.start, node.end), replacement };
}

/** Two characters that would become one word, one operator or a comment. */
const JOINS_UP = /^(?:[\p{ID_Continue}$]{2}|\+\+|--|\/[/*])$/u;

function dropNot(node: SyntaxNode, text: string): Bug | undefined {
  if (!isNot(node) || isTurnedBySwap(node)) return undefined;
  const original = text.slice(node.start, node.end);
  const rest = original.slice(1).trimStart();
  // `return!x` must become `return x`.
  const space = JOINS_UP.test(`${text[node.start - 1] ?? ''}${rest[0] ?? ''}`) ? ' ' : '';
  return { kind: 'lost-not', start: node.start, original, replacement: `${space}${rest}` };
}

function turnStep(node: SyntaxNode, text: string): Bug {
  const original = String(node['operator']);
  const turned = original === '++' ? '--' : '++';
  const isPrefix = node['prefix'] === true;
  const start = isPrefix ? node.start : node.end - original.length;
  // `a-++b` must become `a- --b`, because `a---b` takes the step on `a`.
  const replacement = isPrefix && text[start - 1] === turned[0] ? ` ${turned}` : turned;
  return { kind: 'wrong-step', start, original, replacement };
}

function forgetOldValue(node: SyntaxNode, text: string): Bug {
  return { kind: 'wrong-step', start: operatorAfter(node['left'] as SyntaxNode, text), original: '+=', replacement: '=' };
}

/** Where the operator after this operand starts. Closing brackets, white space and comments can stand between them. */
function operatorAfter(operand: SyntaxNode, text: string): number {
  return afterSpace(afterBrackets(operand, text), text);
}

/** The end of the operand together with the brackets around it, which are not part of its node. */
function afterBrackets(operand: SyntaxNode, text: string): number {
  let end = operand.end;
  for (let next = afterSpace(end, text); text[next] === ')'; next = afterSpace(end, text)) end = next + 1;
  return end;
}

function afterSpace(start: number, text: string): number {
  const space = /(?:\s|\/\*[\s\S]*?\*\/|\/\/.*)*/y;
  space.lastIndex = start;
  return space.test(text) ? space.lastIndex : start;
}

function swapOperator(node: SyntaxNode, text: string): Bug | undefined {
  const original = String(node['operator']);
  const operator = Object.hasOwn(OPERATORS, original) ? OPERATORS[original] : undefined;
  if (operator === undefined) return undefined;
  const [kind, swapped] = operator;
  const start = operatorAfter(node['left'] as SyntaxNode, text);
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
  if (isTurnedBySwap(test)) return undefined;
  const original = text.slice(test.start, test.end);
  return { kind: 'negated-if', start: test.start, original, replacement: `!(${original})` };
}

function isNot(node: SyntaxNode): boolean {
  return node.type === 'UnaryExpression' && node['operator'] === '!';
}

/** True when swapping the operator or the literal turns the whole condition around, as in `!(a === b)`. */
function isTurnedBySwap(condition: SyntaxNode): boolean {
  if (isNot(condition)) return isTurnedBySwap(condition['argument'] as SyntaxNode);
  return condition['operator'] === '===' || condition['operator'] === '!==' || condition.type === 'BooleanLiteral';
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
