// ─────────────────────────────────────────────────────────────────────
// Structured expression profile data (MN 115 clause 8): the kernel's
// expression AST (src/expressions) projected onto primmel::ExprNode
// instances, and the canonical source text of an Expression.
//
// The source text is the authority and is preserved byte-for-byte
// (`primmel::Expression.source`); `body` is the optional structured AST
// (primmel::ExprNode). Primmel remains the evaluator; LML treats the
// expression as data.
// ─────────────────────────────────────────────────────────────────────

import type { ExprAst } from '../expressions/index';
import { parseExpression } from '../expressions/index';
import type { LmlAttribute, LmlInstance, LmlValue } from './types';
import { PROFILE_ENUMS } from './profile-model';
import { formatLmlValue } from './formatter';

export const EXPRESSION_DIALECTS = PROFILE_ENUMS.ExpressionDialect ?? [
  'ocl',
  'asciimath',
  'latex',
  'unicodemath',
  'mathml',
  'omml',
  'plurimath',
];

const SPAN = { line: 1, column: 1, offset: 0 };

function str(value: string): LmlValue {
  return { kind: 'string', value };
}

function bool(value: boolean): LmlValue {
  return { kind: 'boolean', boolean: value };
}

function attrs(pairs: Array<[string, LmlValue]>): LmlAttribute[] {
  return pairs.map(([key, value]) => ({ key, value, span: SPAN }));
}

function nodeInstance(
  type: string,
  pairs: Array<[string, LmlValue]>,
): LmlInstance {
  return { type, attributes: attrs(pairs), span: SPAN };
}

/** Project an ExprAst onto a primmel::ExprNode instance. */
export function exprAstToNode(ast: ExprAst): LmlInstance {
  const field = (name: string, child: ExprAst): LmlValue => ({
    kind: 'instance',
    instance: exprAstToNode(child),
  });
  switch (ast.type) {
    case 'num':
      return nodeInstance('primmel::ExprNode', [
        ['kind', str('literal')],
        ['value', str(ast.literal ?? String(ast.value))],
        ['literal_type', str('number')],
      ]);
    case 'str':
      return nodeInstance('primmel::ExprNode', [
        ['kind', str('literal')],
        ['value', str(ast.value)],
        ['literal_type', str('string')],
      ]);
    case 'bool':
      return nodeInstance('primmel::ExprNode', [
        ['kind', str('literal')],
        ['value', str(ast.value ? 'true' : 'false')],
        ['literal_type', str('boolean')],
      ]);
    case 'name':
      return nodeInstance('primmel::ExprNode', [
        ['kind', str('path')],
        ['path', str(ast.path.join('.'))],
      ]);
    case 'call':
      return nodeInstance('primmel::ExprNode', [
        ['kind', str('call')],
        ['callee', str(ast.callee)],
        [
          'arguments',
          { kind: 'list', items: ast.args.map(field.bind(null, 'arg')) },
        ],
      ]);
    case 'member':
      return nodeInstance('primmel::ExprNode', [
        ['kind', str('navigation')],
        ['name', str(ast.property)],
        ['left', field('left', ast.object)],
      ]);
    case 'binop':
      return nodeInstance('primmel::ExprNode', [
        ['kind', str('binary')],
        ['operator', str(ast.op)],
        ['left', field('left', ast.left)],
        ['right', field('right', ast.right)],
      ]);
    case 'unop':
      return nodeInstance('primmel::ExprNode', [
        ['kind', str('unary')],
        ['operator', str(ast.op)],
        ['left', field('left', ast.operand)],
      ]);
    case 'ifelse':
      return nodeInstance('primmel::ExprNode', [
        ['kind', str('conditional')],
        ['condition', field('condition', ast.cond)],
        ['then_branch', field('then', ast.then)],
        ['else_branch', field('else', ast.else)],
      ]);
    case 'nav':
      return nodeInstance('primmel::ExprNode', [
        ['kind', str('lambda')],
        ['source', str(ast.source)],
        ['iterator', str(ast.op)],
        ['parameter', str(ast.var)],
        ['body', field('body', ast.body)],
      ]);
  }
}

function nodeAttr(inst: LmlInstance, key: string): LmlValue | undefined {
  return inst.attributes.find(a => a.key === key)?.value;
}

function nodeString(inst: LmlInstance, key: string): string | undefined {
  const v = nodeAttr(inst, key);
  return v?.kind === 'string' ? v.value : undefined;
}

function nodeChild(inst: LmlInstance, key: string): LmlInstance | undefined {
  const v = nodeAttr(inst, key);
  return v?.kind === 'instance' ? v.instance : undefined;
}

/** Render an ExprNode tree back to canonical expression source. */
export function exprNodeToSource(node: LmlInstance): string {
  const kind = nodeString(node, 'kind') ?? 'opaque';
  switch (kind) {
    case 'literal': {
      const type = nodeString(node, 'literal_type');
      const value = nodeString(node, 'value') ?? '';
      if (type === 'string') {
        return `'${value}'`;
      }
      return value;
    }
    case 'path':
      return nodeString(node, 'path') ?? nodeString(node, 'name') ?? '';
    case 'call': {
      const callee = nodeString(node, 'callee') ?? '';
      const argsVal = nodeAttr(node, 'arguments');
      const args =
        argsVal?.kind === 'list'
          ? (argsVal.items ?? [])
              .map(a =>
                a.kind === 'instance' ? exprNodeToSource(a.instance!) : '',
              )
              .filter(a => a !== '')
          : [];
      return `${callee}(${args.join(', ')})`;
    }
    case 'navigation': {
      const left = nodeChild(node, 'left');
      const name = nodeString(node, 'name') ?? '';
      return left ? `${exprNodeToSource(left)}.${name}` : name;
    }
    case 'binary': {
      const left = nodeChild(node, 'left');
      const right = nodeChild(node, 'right');
      const op = nodeString(node, 'operator') ?? '';
      return `${left ? exprNodeToSource(left) : ''} ${op} ${right ? exprNodeToSource(right) : ''}`;
    }
    case 'unary': {
      const operand = nodeChild(node, 'left');
      const op = nodeString(node, 'operator') ?? '';
      return op === 'not'
        ? `not ${operand ? exprNodeToSource(operand) : ''}`
        : `${op}${operand ? exprNodeToSource(operand) : ''}`;
    }
    case 'conditional': {
      const c = nodeChild(node, 'condition');
      const t = nodeChild(node, 'then_branch');
      const e = nodeChild(node, 'else_branch');
      return `if ${c ? exprNodeToSource(c) : ''} then ${t ? exprNodeToSource(t) : ''} else ${e ? exprNodeToSource(e) : ''} endif`;
    }
    case 'lambda': {
      const body = nodeChild(node, 'body');
      return `${nodeString(node, 'source') ?? ''} -> ${nodeString(node, 'iterator') ?? ''}(${nodeString(node, 'parameter') ?? ''} | ${body ? exprNodeToSource(body) : ''})`;
    }
    default:
      return nodeString(node, 'source') ?? '';
  }
}

/** Build a primmel::Expression instance from a source text and dialect.
 *  When the source parses as an OCL expression the structured `body` is
 *  attached (never a replacement for the verbatim `source`). */
export function expressionFromSource(
  source: string,
  dialect = 'ocl',
): LmlInstance {
  const pairs: Array<[string, LmlValue]> = [
    ['dialect', str(dialect)],
    ['source', str(source)],
  ];
  if (dialect === 'ocl') {
    try {
      const ast = parseExpression(stripOclWrapper(source));
      pairs.push(['body', { kind: 'instance', instance: exprAstToNode(ast) }]);
    } catch {
      // an unparseable or opaque expression keeps its verbatim source; the
      // body stays absent (PRFL-010 is a checker diagnostic, not a parse error)
    }
  }
  return nodeInstance('primmel::Expression', pairs);
}

/** Strip the legacy `ocl{...}` wrapper from an expression source. */
export function stripOclWrapper(source: string): string {
  const m = /^\s*ocl\{([\s\S]*)\}\s*$/.exec(source);
  return m ? m[1]! : source;
}

/** The Expression's verbatim source text. */
export function expressionSource(inst: LmlInstance): string {
  return nodeString(inst, 'source') ?? '';
}

export function expressionDialect(inst: LmlInstance): string {
  return nodeString(inst, 'dialect') ?? 'ocl';
}

/** Serialize an expression value to its canonical LML expression form
 *  (used by diagnostics/tests). */
export function formatExpressionValue(inst: LmlInstance): string {
  return formatLmlValue({ kind: 'instance', instance: inst }, 0);
}

/** Retained for tests: whether an expression's body prints to the same
 *  canonical source as its text (C203's consistency leg). */
export function expressionStructureConsistent(inst: LmlInstance): boolean {
  const body = nodeChild(inst, 'body');
  if (!body) {
    return true;
  }
  try {
    const printed = exprNodeToSource(body);
    return (
      normalizedSource(printed) === normalizedSource(expressionSource(inst))
    );
  } catch {
    return false;
  }
}

function normalizedSource(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

export { bool as boolValue };
