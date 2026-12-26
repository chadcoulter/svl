// Package svl implements a compiler from SVL to WebAssembly text (WAT),
// plus a runner that executes the result in-process via wasmtime-go.
package svl

import (
	"fmt"
)

// Token types.
type TokType int

const (
	TOK_EOF TokType = iota
	TOK_INT
	TOK_FLOAT
	TOK_STRING
	TOK_IDENT
	TOK_KW
	TOK_OP
	TOK_PUNCT
)

type Token struct {
	Type TokType
	Val  string // literal text (for INT/FLOAT/STRING/IDENT/OP/PUNCT) or keyword (KW)
	Line int
	Col  int
}

var keywords = map[string]bool{
	"module": true, "struct": true, "func": true, "let": true, "const": true,
	"var": true, "if": true, "then": true, "else": true, "while": true,
	"for": true, "in": true, "return": true, "match": true, "case": true,
	"type": true, "assert": true, "true": true, "false": true, "null": true,
	"break": true, "continue": true, "and": true, "or": true, "not": true,
	"import": true, "export": true, "extern": true, "fn": true, "effect": true,
	"handle": true, "linear": true, "unique": true, "vec": true, "nat": true,
	"as": true, "where": true, "macro": true, "class": true, "instance": true,
	"forall": true, "implies": true, "box": true, "diamond": true,
}

// isKeyword reports whether s is a reserved word.
func isKeyword(s string) bool { return keywords[s] }

// twoCharOps: operators that need two tokens, longest first.
var twoCharOps = []string{
	">=", "<=", "==", "!=", "&&", "||", "<<", ">>", "+=", "-=", "*=", "/=", "%=",
	"..",
}

var singleOps = map[string]bool{
	"+": true, "-": true, "*": true, "/": true, "%": true,
	"<": true, ">": true, "&": true, "|": true, "^": true, "!": true,
	"=": true, "~": true,
}

// Lexer tokenizes SVL source.
type Lexer struct {
	src  []rune
	pos  int
	line int
	col  int
}

func NewLexer(src string) *Lexer {
	return &Lexer{src: []rune(src), line: 1, col: 1}
}

func (l *Lexer) peek() rune {
	if l.pos >= len(l.src) {
		return 0
	}
	return l.src[l.pos]
}
func (l *Lexer) peekAt(n int) rune {
	if l.pos+n >= len(l.src) {
		return 0
	}
	return l.src[l.pos+n]
}
func (l *Lexer) advance() rune {
	c := l.src[l.pos]
	l.pos++
	if c == '\n' {
		l.line++
		l.col = 1
	} else {
		l.col++
	}
	return c
}

// Lex produces the token stream.
func Lex(src string) ([]Token, error) {
	l := NewLexer(src)
	var toks []Token
	for {
		t, err := l.next()
		if err != nil {
			return nil, err
		}
		toks = append(toks, t)
		if t.Type == TOK_EOF {
			break
		}
	}
	return toks, nil
}

func (l *Lexer) next() (Token, error) {
	// skip whitespace and comments
	for {
		c := l.peek()
		if c == ' ' || c == '\t' || c == '\r' || c == '\n' {
			l.advance()
			continue
		}
		if c == '/' && l.peekAt(1) == '/' {
			for l.peek() != '\n' && l.peek() != 0 {
				l.advance()
			}
			continue
		}
		if c == '/' && l.peekAt(1) == '*' {
			l.advance()
			l.advance()
			for l.peek() != 0 {
				if l.peek() == '*' && l.peekAt(1) == '/' {
					l.advance()
					l.advance()
					break
				}
				l.advance()
			}
			continue
		}
		break
	}
	startLine, startCol := l.line, l.col
	c := l.peek()
	if c == 0 {
		return Token{Type: TOK_EOF, Val: "", Line: startLine, Col: startCol}, nil
	}

	// numbers (negation is a unary operator, so `1-2` lexes as `1 - 2`)
	if isDigit(c) {
		start := l.pos
		isFloat := false
		for isDigit(l.peek()) {
			l.advance()
		}
		if l.peek() == '.' && isDigit(l.peekAt(1)) {
			isFloat = true
			l.advance()
			for isDigit(l.peek()) {
				l.advance()
			}
		}
		// exponent
		if (l.peek() == 'e' || l.peek() == 'E') && (isDigit(l.peekAt(1)) || ((l.peekAt(1) == '+' || l.peekAt(1) == '-') && isDigit(l.peekAt(2)))) {
			isFloat = true
			l.advance()
			if l.peek() == '+' || l.peek() == '-' {
				l.advance()
			}
			for isDigit(l.peek()) {
				l.advance()
			}
		}
		text := string(l.src[start:l.pos])
		tt := TOK_INT
		if isFloat {
			tt = TOK_FLOAT
		}
		return Token{Type: tt, Val: text, Line: startLine, Col: startCol}, nil
	}

	// string
	if c == '"' {
		l.advance()
		var sb []rune
		for {
			ch := l.peek()
			if ch == 0 {
				return Token{}, fmtErr(startLine, startCol, "unterminated string literal")
			}
			if ch == '"' {
				l.advance()
				break
			}
			if ch == '\\' {
				l.advance()
				esc := l.peek()
				switch esc {
				case 'n':
					sb = append(sb, '\n')
				case 't':
					sb = append(sb, '\t')
				case 'r':
					sb = append(sb, '\r')
				case '\\':
					sb = append(sb, '\\')
				case '"':
					sb = append(sb, '"')
				case '0':
					sb = append(sb, 0)
				case 'u':
					// \uXXXX
					l.advance()
					hex := ""
					for i := 0; i < 4 && l.peek() != 0; i++ {
						hex += string(l.peek())
						l.advance()
					}
					var v rune
					fmt.Sscanf(hex, "%x", &v)
					sb = append(sb, v)
				default:
					sb = append(sb, esc)
				}
				l.advance()
				continue
			}
			sb = append(sb, l.advance())
		}
		return Token{Type: TOK_STRING, Val: string(sb), Line: startLine, Col: startCol}, nil
	}

	// identifiers / keywords
	if isAlpha(c) || c == '_' {
		start := l.pos
		for isAlphaNum(l.peek()) || l.peek() == '_' {
			l.advance()
		}
		text := string(l.src[start:l.pos])
		tt := TOK_IDENT
		if isKeyword(text) {
			tt = TOK_KW
		}
		return Token{Type: tt, Val: text, Line: startLine, Col: startCol}, nil
	}

	// operators (multi-char first)
	if l.pos+1 < len(l.src) {
		for _, op := range twoCharOps {
			if string(l.src[l.pos:l.pos+2]) == op {
				l.advance()
				l.advance()
				return Token{Type: TOK_OP, Val: op, Line: startLine, Col: startCol}, nil
			}
		}
	}
	if singleOps[string(c)] {
		l.advance()
		return Token{Type: TOK_OP, Val: string(c), Line: startLine, Col: startCol}, nil
	}
	// punctuation
	if stringsContainsRune("(){}[],:.;", c) {
		l.advance()
		return Token{Type: TOK_PUNCT, Val: string(c), Line: startLine, Col: startCol}, nil
	}

	return Token{}, fmtErr(startLine, startCol, fmt.Sprintf("unexpected character %q", string(c)))
}

func isDigit(c rune) bool { return c >= '0' && c <= '9' }
func isAlpha(c rune) bool {
	return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_'
}
func isAlphaNum(c rune) bool { return isAlpha(c) || isDigit(c) }
func stringsContainsRune(s string, r rune) bool {
	for _, c := range s {
		if c == r {
			return true
		}
	}
	return false
}

func fmtErr(line, col int, msg string) error {
	return &SVLParseError{Msg: msg, Line: line, Col: col}
}

// SVLParseError is a lexical or syntactic error with a position.
type SVLParseError struct {
	Msg  string
	Line int
	Col  int
}

func (e *SVLParseError) Error() string {
	return fmt.Sprintf("line %d col %d: %s", e.Line, e.Col, e.Msg)
}