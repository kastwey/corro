// test/helpers/htmlSinks.ts — finds what reaches an HTML sink without having been escaped.
//
// A sink is anything that makes the browser PARSE a string as markup: an assignment to
// `innerHTML`/`outerHTML`, `insertAdjacentHTML`, and the dialog manager's `contentHtml` option.
// A `style` is a sink of its own kind: `element.style.x = value`, `style.setProperty(name, value)`
// and a `style="..."` attribute inside markup, where escaping is no protection at all.
// Translations, names and package text are all attacker-reachable (an uploaded package replaces
// `game.*` translations), so the only values allowed to flow into a sink are:
//
//   - text the author wrote (string literals, and values typed as a union of literals);
//   - numbers and booleans;
//   - the result of `escapeHtml(...)`;
//   - the result of a REVIEWED producer of markup (the allowlist the caller passes in);
//   - and anything built out of those: templates, `+`, `?:`, `||`, `??`, `&&`, `.map(...).join()`,
//     a variable holding one of them, a function of the project returning one of them.
//
// Everything else is reported. The walk uses the type checker, so it follows a value through
// variables, helper functions and methods in other modules rather than looking at one line.

import ts from 'typescript';
import { dirname, join, relative } from 'node:path';

export interface SinkFinding {
	/** `src/file.ts:line` of the sink. */
	sink: string;
	/** `src/file.ts:line` of the expression that is not known to be safe. */
	at: string;
	/** Its source text (first line). */
	expression: string;
}

export interface SinkScan {
	/** Number of sinks inspected (so a test can tell the scan is not vacuous). */
	sinks: number;
	findings: SinkFinding[];
	/** Names of allowlisted producers that were actually met on the way to a sink. */
	usedProducers: Set<string>;
}

const PASS_THROUGH_ARRAY_METHODS = new Set(['filter', 'slice', 'reverse', 'sort', 'concat']);

/** Scans every source file of `program` under `root` (files outside it are only followed into). */
export function scanHtmlSinks(
	program: ts.Program,
	root: string,
	trustedProducers: ReadonlySet<string>,
	/** Functions that only JOIN an array of pieces (first argument): as safe as the pieces. */
	joiners: ReadonlySet<string> = new Set(),
): SinkScan {
	const checker = program.getTypeChecker();
	const usedProducers = new Set<string>();
	const findings: SinkFinding[] = [];
	let sinks = 0;

	const where = (node: ts.Node): string => {
		const file = node.getSourceFile();
		const { line } = file.getLineAndCharacterOfPosition(node.getStart());
		return `${relative(root, file.fileName).split('\\').join('/')}:${line + 1}`;
	};

	/** Numbers, booleans and unions of string literals cannot carry markup. */
	const isInertType = (node: ts.Expression): boolean => {
		const inert = (type: ts.Type): boolean => {
			if (type.isUnion()) return type.types.every(inert);
			return (type.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike
				| ts.TypeFlags.StringLiteral | ts.TypeFlags.Undefined | ts.TypeFlags.Null)) !== 0;
		};
		const type = checker.getTypeAtLocation(node);
		// `undefined`/`null` alone say nothing; they only pass as members of an inert union.
		if ((type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) return false;
		return inert(type);
	};

	const resolve = (node: ts.Node): ts.Symbol | undefined => {
		let symbol = checker.getSymbolAtLocation(node);
		if (symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0) symbol = checker.getAliasedSymbol(symbol);
		return symbol;
	};

	const calleeName = (callee: ts.Expression): string | undefined =>
		ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;

	const sourceFiles = program.getSourceFiles().filter(file => !file.isDeclarationFile);
	const inProgress = new Set<ts.Node>();
	// Inside a `style="..."` attribute escaping is not enough (it stops markup, not `url(...)` or a
	// second declaration), so a value is judged twice: as markup, and as a piece of CSS.
	let inCss = false;
	const memos = { html: new Map<ts.Node, ts.Expression[]>(), css: new Map<ts.Node, ts.Expression[]>() };
	const memo = {
		get: (node: ts.Node) => (inCss ? memos.css : memos.html).get(node),
		set: (node: ts.Node, unsafe: ts.Expression[]) => { (inCss ? memos.css : memos.html).set(node, unsafe); },
	};

	// Everything the project ever puts in a declared field: the `{ art: ... }` literals that fit the
	// interface declaring it, and `thing.art = ...` assignments. Indexed once, on first use.
	let literalFields: Map<string, { literal: ts.ObjectLiteralExpression; value: ts.Expression }[]> | undefined;
	let assignedFields: Map<ts.Symbol, ts.Expression[]> | undefined;
	const writesOf = (field: ts.Symbol, owner: ts.Node): ts.Expression[] => {
		if (!literalFields || !assignedFields) {
			const literals: NonNullable<typeof literalFields> = new Map();
			const assigned: NonNullable<typeof assignedFields> = new Map();
			const collect = (node: ts.Node): void => {
				if (ts.isObjectLiteralExpression(node)) {
					for (const property of node.properties) {
						if (!property.name || !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) continue;
						const value = ts.isPropertyAssignment(property) ? property.initializer
							: ts.isShorthandPropertyAssignment(property) || ts.isMethodDeclaration(property) ? property.name as ts.Identifier
							: undefined;
						if (value) literals.set(property.name.text, [...(literals.get(property.name.text) ?? []), { literal: node, value }]);
					}
				} else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
					&& ts.isPropertyAccessExpression(node.left)) {
					const symbol = checker.getSymbolAtLocation(node.left.name);
					if (symbol) assigned.set(symbol, [...(assigned.get(symbol) ?? []), node.right]);
				}
				ts.forEachChild(node, collect);
			};
			sourceFiles.forEach(collect);
			literalFields = literals;
			assignedFields = assigned;
		}
		const ownerType = checker.getTypeAtLocation(owner);
		return [
			...(literalFields.get(field.name) ?? [])
				.filter(({ literal }) => checker.isTypeAssignableTo(checker.getTypeAtLocation(literal), ownerType))
				.map(({ value }) => value),
			...(assignedFields.get(field) ?? []),
		];
	};

	/** Whether a declaration can be reached from outside its own file. */
	const isExported = (node: ts.Node): boolean => {
		for (let current: ts.Node | undefined = node; current && !ts.isSourceFile(current); current = current.parent) {
			if (ts.canHaveModifiers(current) && ts.getModifiers(current)?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) return true;
			if (ts.isBlock(current) || ts.isClassDeclaration(current)) break;
		}
		return false;
	};

	/**
	 * What a parameter can be: when its function is a plain function, an arrow held in a constant or
	 * a private method, and is only ever CALLED, the argument of every call. Otherwise null: unknown.
	 */
	const argumentMemo = new Map<ts.ParameterDeclaration, ts.Expression[] | null>();
	const parameterArguments = (parameter: ts.ParameterDeclaration): ts.Expression[] | null => {
		const known = argumentMemo.get(parameter);
		if (known !== undefined) return known;
		const fn = parameter.parent;
		let name: ts.Node | undefined;
		let everywhere = false;
		if (ts.isFunctionDeclaration(fn) && fn.name) { name = fn.name; everywhere = isExported(fn); }
		else if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isVariableDeclaration(fn.parent)
			&& ts.isIdentifier(fn.parent.name)) { name = fn.parent.name; everywhere = isExported(fn.parent.parent.parent); }
		else if (ts.isMethodDeclaration(fn) && fn.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.PrivateKeyword)) name = fn.name;
		const symbol = name && checker.getSymbolAtLocation(name);
		let passed: ts.Expression[] | null = [];
		if (!symbol || parameter.dotDotDotToken || !ts.isIdentifier(parameter.name)) passed = null;
		const index = fn.parameters.indexOf(parameter);
		const visit = (node: ts.Node): void => {
			if (!passed) return;
			if ((ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) && node !== name && resolve(node) === symbol) {
				if (ts.isImportSpecifier(node.parent) || ts.isExportSpecifier(node.parent)) return;
				const reference = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node;
				const call = reference.parent;
				const argument = ts.isCallExpression(call) && call.expression === reference && !call.arguments.some(ts.isSpreadElement)
					? call.arguments[index] ?? parameter.initializer
					: undefined;
				if (argument) passed.push(argument);
				else if (!ts.isCallExpression(call) || call.expression !== reference || !parameter.questionToken) passed = null;
			}
			ts.forEachChild(node, visit);
		};
		// A function other modules can import is judged by every call in the client.
		(everywhere ? sourceFiles : [parameter.getSourceFile()]).forEach(visit);
		if (passed?.length === 0) passed = null; // never called here: its callers are not known
		argumentMemo.set(parameter, passed);
		return passed;
	};

	const unsafeParameter = (parameter: ts.ParameterDeclaration, use: ts.Expression): ts.Expression[] => {
		const known = memo.get(parameter);
		if (known) return known;
		if (inProgress.has(parameter)) return [];
		const passed = parameterArguments(parameter);
		if (!passed) return [use];
		inProgress.add(parameter);
		const unsafe = passed.flatMap(unsafeLeaves);
		inProgress.delete(parameter);
		memo.set(parameter, unsafe);
		return unsafe;
	};

	// A declaration being examined counts as safe while it is examined (a recursive builder).
	/** The unsafe leaves among everything a function can return. */
	const unsafeReturns = (fn: ts.SignatureDeclaration & { body?: ts.Node }): ts.Expression[] => {
		const known = memo.get(fn);
		if (known) return known;
		if (inProgress.has(fn) || !fn.body) return [];
		inProgress.add(fn);
		const unsafe: ts.Expression[] = [];
		if (!ts.isBlock(fn.body)) {
			unsafe.push(...unsafeLeaves(fn.body as ts.Expression));
		} else {
			const visit = (node: ts.Node): void => {
				if (node !== fn.body && ts.isFunctionLike(node)) return; // a nested function's returns are its own
				if (ts.isReturnStatement(node) && node.expression) unsafe.push(...unsafeLeaves(node.expression));
				ts.forEachChild(node, visit);
			};
			visit(fn.body);
		}
		inProgress.delete(fn);
		memo.set(fn, unsafe);
		return unsafe;
	};

	/** Every value a variable can hold: its initialiser and each later `=`/`+=` in its scope. */
	const unsafeVariable = (declaration: ts.VariableDeclaration, symbol: ts.Symbol): ts.Expression[] => {
		const known = memo.get(declaration);
		if (known) return known;
		if (inProgress.has(declaration)) return [];
		inProgress.add(declaration);
		const unsafe: ts.Expression[] = [];
		if (declaration.initializer) unsafe.push(...unsafeLeaves(declaration.initializer));
		else if (ts.isIdentifier(declaration.name) && (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) !== 0) unsafe.push(declaration.name);
		if ((ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) === 0) {
			const visit = (node: ts.Node): void => {
				if (ts.isBinaryExpression(node)
					&& (node.operatorToken.kind === ts.SyntaxKind.EqualsToken || node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken)
					&& ts.isIdentifier(node.left) && checker.getSymbolAtLocation(node.left) === symbol) {
					unsafe.push(...unsafeLeaves(node.right));
				}
				ts.forEachChild(node, visit);
			};
			visit(declaration.getSourceFile());
		}
		inProgress.delete(declaration);
		memo.set(declaration, unsafe);
		return unsafe;
	};

	/** An array whose elements are all safe (for `.join`). */
	const unsafeArray = (node: ts.Expression): ts.Expression[] => {
		if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return unsafeArray(node.expression);
		if (ts.isArrayLiteralExpression(node)) {
			return node.elements.flatMap(element => ts.isSpreadElement(element) ? unsafeArray(element.expression) : unsafeLeaves(element));
		}
		if (ts.isConditionalExpression(node)) return [...unsafeArray(node.whenTrue), ...unsafeArray(node.whenFalse)];
		if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
			const method = node.expression.name.text;
			if (method === 'map' || method === 'flatMap') {
				const callback = node.arguments[0];
				if (callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
					if (method === 'map') return unsafeReturns(callback);
					// flatMap: the callback returns arrays (or single values) of pieces.
					return ts.isBlock(callback.body) ? unsafeReturnsAsArrays(callback) : unsafeArrayOrValue(callback.body);
				}
				if (callback && ts.isIdentifier(callback)) {
					const fn = resolve(callback)?.declarations?.find(ts.isFunctionLike);
					if (fn) return unsafeReturns(fn as ts.SignatureDeclaration & { body?: ts.Node });
				}
				return [node];
			}
			if (PASS_THROUGH_ARRAY_METHODS.has(method)) {
				return [...unsafeArray(node.expression.expression),
					...(method === 'concat' ? node.arguments.flatMap(unsafeArray) : [])];
			}
		}
		if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
			&& ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Array'
			&& node.expression.name.text === 'from' && node.arguments[1]
			&& (ts.isArrowFunction(node.arguments[1]) || ts.isFunctionExpression(node.arguments[1]))) {
			return unsafeReturns(node.arguments[1]);
		}
		if (ts.isIdentifier(node)) {
			const symbol = resolve(node);
			const declaration = symbol?.declarations?.find(ts.isVariableDeclaration);
			if (symbol && declaration) {
				const unsafe = declaration.initializer ? unsafeArray(declaration.initializer) : [node as ts.Expression];
				// `rows.push(piece)` adds to it later.
				const visit = (child: ts.Node): void => {
					if (ts.isCallExpression(child) && ts.isPropertyAccessExpression(child.expression)
						&& ['push', 'unshift'].includes(child.expression.name.text)
						&& ts.isIdentifier(child.expression.expression)
						&& checker.getSymbolAtLocation(child.expression.expression) === symbol) {
						unsafe.push(...child.arguments.flatMap(argument =>
							ts.isSpreadElement(argument) ? unsafeArray(argument.expression) : unsafeLeaves(argument)));
					}
					ts.forEachChild(child, visit);
				};
				visit(declaration.getSourceFile());
				return unsafe;
			}
		}
		return [node];
	};

	const unsafeArrayOrValue = (node: ts.Expression): ts.Expression[] => {
		const type = checker.getTypeAtLocation(node);
		return checker.isArrayType(type) ? unsafeArray(node) : unsafeLeaves(node);
	};

	const unsafeReturnsAsArrays = (fn: ts.ArrowFunction | ts.FunctionExpression): ts.Expression[] => {
		const unsafe: ts.Expression[] = [];
		const visit = (node: ts.Node): void => {
			if (node !== fn.body && ts.isFunctionLike(node)) return;
			if (ts.isReturnStatement(node) && node.expression) unsafe.push(...unsafeArrayOrValue(node.expression));
			ts.forEachChild(node, visit);
		};
		visit(fn.body);
		return unsafe;
	};

	/** What calling `callee` can return, for a function held in a field or a variable. */
	const unsafeCallable = (callee: ts.Expression, call: ts.Expression): ts.Expression[] => {
		if (ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) return unsafeReturns(callee);
		if (ts.isIdentifier(callee)) {
			if (trustedProducers.has(callee.text)) {
				usedProducers.add(callee.text);
				return [];
			}
			const declarations = resolve(callee)?.declarations ?? [];
			const fn = declarations.find((candidate): candidate is ts.SignatureDeclaration & { body?: ts.Node } =>
				ts.isFunctionLike(candidate) && 'body' in candidate && !!candidate.body);
			if (fn) return unsafeReturns(fn);
			const variable = declarations.find(ts.isVariableDeclaration);
			if (variable?.initializer) return unsafeCallable(variable.initializer, call);
			// A callback handed to a private helper: every function it is ever called with.
			const parameter = declarations.find(ts.isParameter);
			const passed = parameter && !inProgress.has(parameter) ? parameterArguments(parameter) : null;
			if (parameter && passed) {
				inProgress.add(parameter);
				const unsafe = passed.flatMap(argument => unsafeCallable(argument, call));
				inProgress.delete(parameter);
				return unsafe;
			}
		}
		return [call];
	};

	/** A template or a `+` chain as the run of literal text and values it writes, in order. */
	const pieces = (node: ts.Expression): (string | ts.Expression)[] => {
		if (ts.isParenthesizedExpression(node)) return pieces(node.expression);
		if (ts.isStringLiteralLike(node)) return [node.text];
		if (ts.isTemplateExpression(node)) {
			return [node.head.text, ...node.templateSpans.flatMap(span => [...pieces(span.expression), span.literal.text])];
		}
		if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
			return [...pieces(node.left), ...pieces(node.right)];
		}
		return [node];
	};

	/** The leaves of `node` that are not known to be safe markup. Empty means safe. */
	function unsafeLeaves(node: ts.Expression): ts.Expression[] {
		if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)
			|| ts.isSatisfiesExpression(node)) return unsafeLeaves(node.expression);
		if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) || node.kind === ts.SyntaxKind.NullKeyword
			|| (ts.isIdentifier(node) && node.text === 'undefined')) return [];
		// A lookup in a table the author wrote: `COLOURS[kind]` is as safe as the table's values.
		if (ts.isElementAccessExpression(node) || ts.isPropertyAccessExpression(node)) {
			const table = resolve(node.expression)?.declarations?.find(ts.isVariableDeclaration);
			let literal = table?.initializer;
			while (literal && (ts.isAsExpression(literal) || ts.isSatisfiesExpression(literal) || ts.isParenthesizedExpression(literal))) literal = literal.expression;
			if (table && literal && (ts.getCombinedNodeFlags(table) & ts.NodeFlags.Const) !== 0
				&& (ts.isObjectLiteralExpression(literal) || ts.isArrayLiteralExpression(literal))) {
				const values = ts.isArrayLiteralExpression(literal)
					? literal.elements.map(element => ts.isSpreadElement(element) ? undefined : element)
					: literal.properties.map(property => ts.isPropertyAssignment(property) ? property.initializer : undefined);
				return values.some(value => !value) ? [node] : values.flatMap(value => unsafeLeaves(value!));
			}
		}
		if (ts.isTemplateExpression(node) || (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)) {
			// Read left to right, so each value knows whether it stands inside a style attribute.
			let written = '';
			return pieces(node).flatMap(piece => {
				if (typeof piece === 'string') { written += piece; return []; }
				const css = /\bstyle\s*=\s*"[^"]*$/.test(written);
				written += '\u0000';
				if (!css || inCss) return unsafeLeaves(piece);
				inCss = true;
				try { return unsafeLeaves(piece); } finally { inCss = false; }
			});
		}
		if (ts.isConditionalExpression(node)) return [...unsafeLeaves(node.whenTrue), ...unsafeLeaves(node.whenFalse)];
		if (ts.isBinaryExpression(node)) {
			switch (node.operatorToken.kind) {
				case ts.SyntaxKind.BarBarToken:
				case ts.SyntaxKind.QuestionQuestionToken:
					return [...unsafeLeaves(node.left), ...unsafeLeaves(node.right)];
				// `condition && markup`: a falsy left side renders as nothing worth parsing.
				case ts.SyntaxKind.AmpersandAmpersandToken:
					return unsafeLeaves(node.right);
			}
		}
		if (isInertType(node)) return [];
		if (ts.isPropertyAccessExpression(node)) {
			// What the browser computed and serialised itself.
			if (ts.isCallExpression(node.expression) && calleeName(node.expression.expression) === 'getComputedStyle') return [];
			// The dialog manager's own read of the option: every WRITE of it is a sink checked here.
			if (node.name.text === 'contentHtml') return [];
			// `point.x` where `point` is an object literal of the project: as safe as what was put in it.
			const field = checker.getSymbolAtLocation(node.name);
			const declarations = field?.declarations ?? [];
			if (declarations.length > 0 && declarations.every(ts.isPropertyAssignment)) {
				return declarations.flatMap(declaration => unsafeLeaves(declaration.initializer));
			}
			// A field declared by an interface of the project: as safe as everything written to it.
			if (field && declarations.length > 0 && declarations.every(declaration =>
				ts.isPropertySignature(declaration) && !declaration.getSourceFile().isDeclarationFile)) {
				if (inProgress.has(declarations[0])) return [];
				const writes = writesOf(field, declarations[0].parent);
				if (writes.length === 0) return [node]; // never written here: it arrives as data
				inProgress.add(declarations[0]);
				const unsafe = writes.flatMap(unsafeLeaves);
				inProgress.delete(declarations[0]);
				return unsafe;
			}
		}
		if (ts.isCallExpression(node)) {
			const name = calleeName(node.expression);
			// A number written out is still only digits.
			if ((name === 'toFixed' || name === 'toString') && ts.isPropertyAccessExpression(node.expression)
				&& isInertType(node.expression.expression)) return [];
			if (name === 'escapeHtml') return inCss && node.arguments[0] ? unsafeLeaves(node.arguments[0]) : [];
			if (name === 'join' && ts.isPropertyAccessExpression(node.expression)) {
				const separator = node.arguments[0];
				return [...(separator ? unsafeLeaves(separator) : []), ...unsafeArray(node.expression.expression)];
			}
			if (name === 'String' && node.arguments.length === 1 && isInertType(node.arguments[0])) return [];
			if (name === 'repeat' && ts.isPropertyAccessExpression(node.expression)) return unsafeLeaves(node.expression.expression);
			if (name && trustedProducers.has(name)) {
				usedProducers.add(name);
				return [];
			}
			if (name && joiners.has(name) && node.arguments[0]) return unsafeArray(node.arguments[0]);
			const declaration = resolve(node.expression)?.declarations
				?.find((candidate): candidate is ts.SignatureDeclaration & { body?: ts.Node } =>
					ts.isFunctionLike(candidate) && 'body' in candidate && !!candidate.body);
			if (declaration) return unsafeReturns(declaration);
			const variable = resolve(node.expression)?.declarations?.find(ts.isVariableDeclaration);
			if (variable?.initializer && (ts.isArrowFunction(variable.initializer) || ts.isFunctionExpression(variable.initializer))) {
				return unsafeReturns(variable.initializer);
			}
			if (ts.isIdentifier(node.expression) && resolve(node.expression)?.declarations?.some(ts.isParameter)) {
				return unsafeCallable(node.expression, node);
			}
			// `family.face(...)`: a function kept in a declared field — every function ever put there.
			const field = ts.isPropertyAccessExpression(node.expression) ? checker.getSymbolAtLocation(node.expression.name) : undefined;
			if (field?.declarations?.length && field.declarations.every(declaration =>
				(ts.isPropertySignature(declaration) || ts.isMethodSignature(declaration)) && !declaration.getSourceFile().isDeclarationFile)) {
				const writes = writesOf(field, field.declarations[0].parent);
				if (writes.length > 0) return writes.flatMap(write => unsafeCallable(write, node));
			}
			return [node];
		}
		if (ts.isIdentifier(node)) {
			const symbol = resolve(node);
			const declaration = symbol?.declarations?.find(ts.isVariableDeclaration);
			if (symbol && declaration && ts.isIdentifier(declaration.name)) return unsafeVariable(declaration, symbol);
			const parameter = symbol?.declarations?.find(ts.isParameter);
			if (parameter) return unsafeParameter(parameter, node);
			// `const { shapes } = TABLE[key]`: the field of whatever is taken apart.
			const binding = symbol?.declarations?.find(ts.isBindingElement);
			if (binding && ts.isObjectBindingPattern(binding.parent) && ts.isVariableDeclaration(binding.parent.parent)
				&& binding.parent.parent.initializer && !binding.dotDotDotToken && !binding.initializer) {
				const key = binding.propertyName ?? binding.name;
				const field = ts.isIdentifier(key)
					? checker.getPropertyOfType(checker.getTypeAtLocation(binding.parent.parent.initializer), key.text) : undefined;
				const declaration = field?.declarations?.[0];
				if (field && declaration && ts.isPropertySignature(declaration) && !declaration.getSourceFile().isDeclarationFile
					&& !inProgress.has(declaration)) {
					const writes = writesOf(field, declaration.parent);
					if (writes.length > 0) {
						inProgress.add(declaration);
						const unsafe = writes.flatMap(unsafeLeaves);
						inProgress.delete(declaration);
						return unsafe;
					}
				}
			}
			if (node.text && trustedProducers.has(node.text)) {
				usedProducers.add(node.text);
				return [];
			}
		}
		return [node];
	}

	const report = (sink: ts.Node, value: ts.Expression, css = false): void => {
		sinks++;
		inCss = css;
		const unsafe = new Set(unsafeLeaves(value));
		inCss = false;
		for (const leaf of unsafe) {
			findings.push({ sink: where(sink), at: where(leaf), expression: leaf.getText().split('\n')[0].trim() });
		}
	};

	/** `something.style` — the CSSOM door to the same `style` an attribute would set. */
	const isStyleObject = (node: ts.Expression): boolean =>
		ts.isPropertyAccessExpression(node) && node.name.text === 'style';

	const visit = (node: ts.Node): void => {
		if (ts.isBinaryExpression(node)
			&& (node.operatorToken.kind === ts.SyntaxKind.EqualsToken || node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken)
			&& ts.isPropertyAccessExpression(node.left)
			&& (node.left.name.text === 'innerHTML' || node.left.name.text === 'outerHTML')) {
			report(node, node.right);
		} else if (ts.isCallExpression(node) && calleeName(node.expression) === 'insertAdjacentHTML' && node.arguments[1]) {
			report(node, node.arguments[1]);
		} else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
			&& ts.isPropertyAccessExpression(node.left) && isStyleObject(node.left.expression)) {
			report(node, node.right, true); // element.style.background = value
		} else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
			&& node.expression.name.text === 'setProperty' && isStyleObject(node.expression.expression) && node.arguments[1]) {
			report(node, node.arguments[1], true); // element.style.setProperty('--seat-color', value)
		} else if (ts.isCallExpression(node) && calleeName(node.expression) === 'setAttribute'
			&& node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]) && node.arguments[0].text === 'style' && node.arguments[1]) {
			report(node, node.arguments[1], true);
		} else if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'contentHtml') {
			report(node, node.initializer);
		} else if (ts.isShorthandPropertyAssignment(node) && node.name.text === 'contentHtml') {
			report(node, node.name);
		}
		ts.forEachChild(node, visit);
	};

	const prefix = root.endsWith('/') ? root : `${root}/`;
	for (const file of program.getSourceFiles()) {
		if (file.isDeclarationFile || !file.fileName.split('\\').join('/').startsWith(prefix)) continue;
		visit(file);
	}
	return { sinks, findings, usedProducers };
}

/** The client as the build compiles it: `tsconfig.json` next to `src/`. */
export function clientProgram(frontendRoot: string): ts.Program {
	const configPath = join(frontendRoot, 'tsconfig.json');
	const config = ts.readConfigFile(configPath, path => ts.sys.readFile(path));
	const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(configPath));
	return ts.createProgram(parsed.fileNames, { ...parsed.options, noEmit: true });
}

/** A one-file program over `source`, for proving what the scan catches. */
export function programFromSource(source: string, fileName = '/virtual/src/sample.ts'): ts.Program {
	const options: ts.CompilerOptions = { target: ts.ScriptTarget.ES2020, lib: ['lib.dom.d.ts', 'lib.es2020.d.ts'], strict: true, noEmit: true };
	const host = ts.createCompilerHost(options);
	const read = host.getSourceFile.bind(host);
	host.getSourceFile = (name, languageVersion, ...rest) =>
		name === fileName ? ts.createSourceFile(name, source, languageVersion, true) : read(name, languageVersion, ...rest);
	host.fileExists = name => name === fileName || ts.sys.fileExists(name);
	host.readFile = name => name === fileName ? source : ts.sys.readFile(name);
	return ts.createProgram([fileName], options, host);
}
