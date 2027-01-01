import ts from "typescript";

export const MAX_STATIC_CODE_LENGTH = 20_000;
export type StaticLanguage = "javascript" | "typescript";

export interface StaticDiagnostic {
  code: number;
  kind: "syntax" | "unused" | "unreachable" | "duplicate-property";
  line: number;
  column: number;
  message: string;
}
export interface StaticAnalysisResult {
  language: StaticLanguage;
  diagnostics: StaticDiagnostic[];
  truncated: boolean;
}

// The compiler reports selected control-flow and binding grammar errors
// during semantic checking, not parsing. Do not include general type errors.
const SEMANTIC_SYNTAX_CODES = new Set([
  1104, 1105, 1107, 1108, 1115, 1163, 1308,
  1155, // const without initializer
  1182, // destructuring without initializer
  2451, // block-scoped redeclaration
  2528, // multiple default exports
  2392, // multiple constructor implementations (not overload signatures)
  18012, // reserved private constructor name
]);
const UNUSED_CODES = new Set([6133, 6192, 6196, 6198, 6199]);
const UNREACHABLE_CODE = 7027;
const DUPLICATE_PROPERTY_CODE = 1117;

// Analyze exactly one virtual module, without reading imports or executing code.
export function analyzeStaticCode(code: string, language: StaticLanguage): StaticAnalysisResult {
  const name = language === "javascript" ? "snippet.js" : "snippet.ts";
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleDetection: ts.ModuleDetectionKind.Force,
    noLib: true,
    noResolve: true,
    types: [],
    allowJs: true,
    checkJs: true,
    noUnusedLocals: true,
    noUnusedParameters: true,
    allowUnreachableCode: false,
  };
  const host: ts.CompilerHost = {
    getSourceFile: (filename, sourceOptions) => filename === name
      ? ts.createSourceFile(name, code, sourceOptions, true) : undefined,
    getDefaultLibFileName: () => "",
    writeFile() {},
    getCurrentDirectory: () => "",
    getDirectories: () => [],
    fileExists: filename => filename === name,
    readFile: filename => filename === name ? code : undefined,
    getCanonicalFileName: filename => filename,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  };
  const program = ts.createProgram([name], options, host);
  const file = program.getSourceFile(name)!;
  const parserDiagnostics = program.getSyntacticDiagnostics(file);
  // A malformed AST can yield misleading semantic diagnostics. If parsing
  // succeeded, reuse the semantic diagnostics for targeted grammar checks.
  const semanticDiagnostics = parserDiagnostics.length ? [] : program.getSemanticDiagnostics(file);
  const syntax = parserDiagnostics.length ? parserDiagnostics
    : semanticDiagnostics.filter(d => SEMANTIC_SYNTAX_CODES.has(d.code));
  const diagnostics = syntax.length
    ? syntax.map(d => ({ d, kind: "syntax" as const }))
    : semanticDiagnostics
      .filter(d => UNUSED_CODES.has(d.code) || d.code === UNREACHABLE_CODE || d.code === DUPLICATE_PROPERTY_CODE)
      .map(d => ({
        d, kind: d.code === UNREACHABLE_CODE ? "unreachable" as const
          : d.code === DUPLICATE_PROPERTY_CODE ? "duplicate-property" as const
          : "unused" as const,
      }));
  const findings = diagnostics.map(({ d, kind }) => {
    const position = file.getLineAndCharacterOfPosition(d.start ?? 0);
    return {
      code: d.code, kind, line: position.line + 1, column: position.character + 1,
      message: ts.flattenDiagnosticMessageText(d.messageText, " "),
    };
  }).sort((a, b) => a.line - b.line || a.column - b.column || a.code - b.code);
  return { language, diagnostics: findings.slice(0, 100), truncated: findings.length > 100 };
}
