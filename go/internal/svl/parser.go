package svl

import (
	"fmt"
)

type Parser struct {
	toks []Token
	pos  int
}

// Parse parses SVL source into a Program.
func Parse(src string) (*Program, error) {
	toks, err := Lex(src)
	if err != nil {
		return nil, err
	}
	p := &Parser{toks: toks}
	prog, err := p.parseProgram()
	if err != nil {
		return nil, err
	}
	if p.peek().Type != TOK_EOF {
		return nil, p.errAt(p.peek(), fmt.Sprintf("unexpected token %q after program", p.peek().Val))
	}
	return prog, nil
}

func (p *Parser) peek() Token       { return p.toks[p.pos] }
func (p *Parser) peekAt(n int) Token { return p.toks[minInt(p.pos+n, len(p.toks)-1)] }
func (p *Parser) advance() Token    { t := p.toks[p.pos]; if p.pos < len(p.toks)-1 { p.pos++ }; return t }
func (p *Parser) errAt(t Token, msg string) error {
	return &SVLParseError{Msg: msg, Line: t.Line, Col: t.Col}
}

func (p *Parser) checkKW(kw string) bool {
	t := p.peek()
	return t.Type == TOK_KW && t.Val == kw
}
func (p *Parser) checkOp(op string) bool {
	t := p.peek()
	return t.Type == TOK_OP && t.Val == op
}
func (p *Parser) checkPunct(s string) bool {
	t := p.peek()
	return t.Type == TOK_PUNCT && t.Val == s
}
func (p *Parser) expectKW(kw string) error {
	if !p.checkKW(kw) {
		return p.errAt(p.peek(), fmt.Sprintf("expected %q, got %q", kw, p.peek().Val))
	}
	p.advance()
	return nil
}
func (p *Parser) expectOp(op string) error {
	if !p.checkOp(op) {
		return p.errAt(p.peek(), fmt.Sprintf("expected operator %q, got %q", op, p.peek().Val))
	}
	p.advance()
	return nil
}
func (p *Parser) expectPunct(s string) error {
	if !p.checkPunct(s) {
		return p.errAt(p.peek(), fmt.Sprintf("expected %q, got %q", s, p.peek().Val))
	}
	p.advance()
	return nil
}
func (p *Parser) expectIdent() (string, error) {
	t := p.peek()
	if t.Type != TOK_IDENT {
		return "", p.errAt(t, fmt.Sprintf("expected identifier, got %q", t.Val))
	}
	p.advance()
	return t.Val, nil
}

func minInt(a, b int) int { if a < b { return a }; return b }

func (p *Parser) parseProgram() (*Program, error) {
	prog := &Program{}
	if err := p.expectKW("module"); err != nil {
		return nil, err
	}
	name, err := p.expectIdent()
	if err != nil {
		return nil, err
	}
	prog.Name = name
	if err := p.expectPunct("{"); err != nil {
		return nil, err
	}
	for !p.checkPunct("}") {
		if p.checkKW("struct") {
			sd, err := p.parseStruct()
			if err != nil { return nil, err }
			prog.Structs = append(prog.Structs, sd)
		} else if p.checkKW("func") || (p.peek().Type == TOK_IDENT && p.peek().Val == "f" && p.peekAt(1).Type == TOK_IDENT && p.peekAt(2).Type == TOK_PUNCT && p.peekAt(2).Val == "(") {
			// A leading 'f' abbreviates 'func' in minified input.
			fd, err := p.parseFunc()
			if err != nil { return nil, err }
			prog.Funcs = append(prog.Funcs, fd)
		} else if p.checkKW("const") || p.checkKW("var") {
			vd, err := p.parseVarDecl()
			if err != nil { return nil, err }
			prog.Globals = append(prog.Globals, vd)
		} else {
			return nil, p.errAt(p.peek(), fmt.Sprintf("expected struct/func/const/var, got %q", p.peek().Val))
		}
	}
	if err := p.expectPunct("}"); err != nil {
		return nil, err
	}
	// mark main
	for _, f := range prog.Funcs {
		if f.Name == "main" {
			f.IsMain = true
		}
	}
	return prog, nil
}

func (p *Parser) parseType() (*Type, error) {
	t := p.peek()
	if t.Type != TOK_IDENT {
		return nil, p.errAt(t, fmt.Sprintf("expected type, got %q", t.Val))
	}
	p.advance()
	switch t.Val {
	case "int":
		return scalarType("int"), nil
	case "float":
		return scalarType("float"), nil
	case "bool":
		return scalarType("bool"), nil
	case "string":
		return scalarType("string"), nil
	case "void":
		return scalarType("void"), nil
	default:
		return structType(t.Val), nil
	}
}

func (p *Parser) parseStruct() (*StructDecl, error) {
	line := p.peek().Line
	if err := p.expectKW("struct"); err != nil { return nil, err }
	name, err := p.expectIdent()
	if err != nil { return nil, err }
	if err := p.expectPunct("{"); err != nil { return nil, err }
	sd := &StructDecl{Name: name, Line: line}
	for !p.checkPunct("}") {
		fname, err := p.expectIdent()
		if err != nil { return nil, err }
		if err := p.expectPunct(":"); err != nil { return nil, err }
		ftype, err := p.parseType()
		if err != nil { return nil, err }
		sd.Fields = append(sd.Fields, Field{Name: fname, Type: ftype})
		if p.checkPunct(",") {
			p.advance()
		}
	}
	if err := p.expectPunct("}"); err != nil { return nil, err }
	return sd, nil
}

func (p *Parser) parseFunc() (*FuncDecl, error) {
	line := p.peek().Line
	if p.checkKW("func") {
		p.advance()
	} else if p.peek().Type == TOK_IDENT && p.peek().Val == "f" && p.peekAt(1).Type == TOK_IDENT && p.peekAt(2).Type == TOK_PUNCT && p.peekAt(2).Val == "(" {
		p.advance() // consume the minified 'func' abbreviation
	} else {
		return nil, p.errAt(p.peek(), "expected func")
	}
	name, err := p.expectIdent()
	if err != nil { return nil, err }
	if err := p.expectPunct("("); err != nil { return nil, err }
	fd := &FuncDecl{Name: name, Line: line}
	if !p.checkPunct(")") {
		for {
			pname, err := p.expectIdent()
			if err != nil { return nil, err }
			if err := p.expectPunct(":"); err != nil { return nil, err }
			ptype, err := p.parseType()
			if err != nil { return nil, err }
			fd.Params = append(fd.Params, Param{Name: pname, Type: ptype})
			if p.checkPunct(",") {
				p.advance()
				continue
			}
			break
		}
	}
	if err := p.expectPunct(")"); err != nil { return nil, err }
	if err := p.expectKW("type"); err != nil { return nil, err }
	ret, err := p.parseType()
	if err != nil { return nil, err }
	fd.Return = ret
	body, err := p.parseBlock()
	if err != nil { return nil, err }
	fd.Body = body
	return fd, nil
}

func (p *Parser) parseVarDecl() (*VarDecl, error) {
	line := p.peek().Line
	isConst := false
	if p.checkKW("const") { isConst = true }
	p.advance()
	name, err := p.expectIdent()
	if err != nil { return nil, err }
	var typ *Type
	if p.checkPunct(":") {
		p.advance()
		typ, err = p.parseType()
		if err != nil { return nil, err }
	}
	if err := p.expectOp("="); err != nil { return nil, err }
	val, err := p.parseExpression()
	if err != nil { return nil, err }
	if p.checkPunct(";") { p.advance() }
	return &VarDecl{Name: name, Type: typ, Value: val, Const: isConst, Line: line}, nil
}

func (p *Parser) parseBlock() (*Block, error) {
	if err := p.expectPunct("{"); err != nil { return nil, err }
	b := &Block{}
	for !p.checkPunct("}") {
		if p.checkEOF() { return nil, p.errAt(p.peek(), "unterminated block") }
		s, err := p.parseStmt()
		if err != nil { return nil, err }
		if s != nil {
			b.Stmts = append(b.Stmts, s)
		}
	}
	if err := p.expectPunct("}"); err != nil { return nil, err }
	return b, nil
}

func (p *Parser) checkEOF() bool { return p.peek().Type == TOK_EOF }

func (p *Parser) parseStmt() (Stmt, error) {
	t := p.peek()
	switch {
	case t.Type == TOK_KW && t.Val == "let":
		return p.parseLet(false)
	case t.Type == TOK_KW && (t.Val == "const" || t.Val == "var"):
		return p.parseLet(true)
	case t.Type == TOK_KW && t.Val == "if":
		return p.parseIf()
	case t.Type == TOK_KW && t.Val == "while":
		return p.parseWhile()
	case t.Type == TOK_KW && t.Val == "for":
		return p.parseFor()
	case t.Type == TOK_KW && t.Val == "return":
		return p.parseReturn()
	case t.Type == TOK_KW && t.Val == "assert":
		line := p.peek().Line
		p.advance()
		cond, err := p.parseExpression()
		if err != nil { return nil, err }
		if p.checkPunct(";") { p.advance() }
		return &AssertStmt{Cond: cond, Line: line}, nil
	case t.Type == TOK_KW && t.Val == "break":
		p.advance()
		if p.checkPunct(";") { p.advance() }
		return &BreakStmt{Line: t.Line}, nil
	case t.Type == TOK_KW && t.Val == "continue":
		p.advance()
		if p.checkPunct(";") { p.advance() }
		return &ContinueStmt{Line: t.Line}, nil
	case t.Type == TOK_PUNCT && t.Val == "{":
		// bare block statement
		b, err := p.parseBlock()
		if err != nil { return nil, err }
		return &BlockStmt{Block: b, Line: t.Line}, nil
	default:
		// expression statement, or an assignment (target = expr / target op= expr)
		e, err := p.parseExpression()
		if err != nil { return nil, err }
		if av := p.peek().Val; (p.peek().Type == TOK_OP) && (av == "=" || av == "+=" || av == "-=" || av == "*=" || av == "/=" || av == "%=") {
			op := av
			p.advance()
			rhs, err := p.parseExpression()
			if err != nil { return nil, err }
			if p.checkPunct(";") { p.advance() }
			return &AssignStmt{Target: e, Op: op, Value: rhs, Line: t.Line}, nil
		}
		if p.checkPunct(";") { p.advance() }
		return &ExprStmt{Expr: e, Line: t.Line}, nil
	}
}

// parseLet parses `let [const] name [: Type] = expr`.
func (p *Parser) parseLet(isConst bool) (Stmt, error) {
	line := p.peek().Line
	p.advance() // let/const/var
	name, err := p.expectIdent()
	if err != nil { return nil, err }
	var ann *Type
	if p.checkPunct(":") {
		p.advance()
		ann, err = p.parseType()
		if err != nil { return nil, err }
	}
	if err := p.expectOp("="); err != nil { return nil, err }
	val, err := p.parseExpression()
	if err != nil { return nil, err }
	if p.checkPunct(";") { p.advance() }
	return &LetStmt{Name: name, TypeAnn: ann, Value: val, Line: line, IsConst: isConst}, nil
}

func (p *Parser) parseIf() (Stmt, error) {
	line := p.peek().Line
	p.advance() // if
	cond, err := p.parseExpression()
	if err != nil { return nil, err }
	if err := p.expectKW("then"); err != nil { return nil, err }
	if p.checkPunct("{") {
		thenB, err := p.parseBlock()
		if err != nil { return nil, err }
		var elseStmt Stmt
		if p.checkKW("else") {
			p.advance()
			if p.checkKW("if") {
				elseStmt, err = p.parseIf()
				if err != nil { return nil, err }
			} else {
				elseStmt, err = p.parseBlock()
				if err != nil { return nil, err }
			}
		}
		return &IfStmt{Cond: cond, Then: thenB, Else: elseStmt, Line: line}, nil
	}
	// expression form: if cond then expr else expr
	thenExpr, err := p.parseExpression()
	if err != nil { return nil, err }
	var elseExpr Expr
	if p.checkKW("else") {
		p.advance()
		elseExpr, err = p.parseExpression()
		if err != nil { return nil, err }
	}
	if elseExpr == nil {
		return nil, p.errAt(p.peek(), "if expression missing else branch")
	}
	return &ExprStmt{Expr: &IfExpr{Cond: cond, Then: thenExpr, Else: elseExpr, Line: line}, Line: line}, nil
}

func (p *Parser) parseWhile() (Stmt, error) {
	line := p.peek().Line
	p.advance() // while
	cond, err := p.parseExpression()
	if err != nil { return nil, err }
	body, err := p.parseBlock()
	if err != nil { return nil, err }
	return &WhileStmt{Cond: cond, Body: body, Line: line}, nil
}

func (p *Parser) parseFor() (Stmt, error) {
	line := p.peek().Line
	p.advance() // for
	varName, err := p.expectIdent()
	if err != nil { return nil, err }
	if err := p.expectKW("in"); err != nil { return nil, err }
	start, err := p.parseExpression()
	if err != nil { return nil, err }
	f := &ForStmt{Var: varName, Start: start, Line: line}
	if p.checkOp("..") {
		p.advance()
		end, err := p.parseExpression()
		if err != nil { return nil, err }
		f.End = end
	} else {
		// array for-in: start is the iterable, and the loop scans it
		f.Iterable = start
		f.IsArray = true
		f.Start = nil
		f.End = nil
	}
	body, err := p.parseBlock()
	if err != nil { return nil, err }
	f.Body = body
	return f, nil
}

func (p *Parser) parseReturn() (Stmt, error) {
	line := p.peek().Line
	p.advance() // return
	if p.checkPunct(";") || p.checkPunct("}") || p.checkEOF() {
		return &ReturnStmt{Line: line}, nil
	}
	// A bare `return` followed by an operator/closing could be ambiguous with an
	// expression; only parse a value if the next token can start one.
	if p.canStartExpr() {
		v, err := p.parseExpression()
		if err != nil { return nil, err }
		if p.checkPunct(";") { p.advance() }
		return &ReturnStmt{Value: v, HasValue: true, Line: line}, nil
	}
	return &ReturnStmt{Line: line}, nil
}

func (p *Parser) canStartExpr() bool {
	t := p.peek()
	switch t.Type {
	case TOK_INT, TOK_FLOAT, TOK_STRING, TOK_IDENT:
		return true
	case TOK_KW:
		switch t.Val {
		case "true", "false", "null", "if", "not", "match":
			return true
		}
		return false
	case TOK_OP:
		return t.Val == "-" || t.Val == "!" || t.Val == "~" || t.Val == "+"
	case TOK_PUNCT:
		return t.Val == "("
	}
	return false
}

func (p *Parser) parseAssert() (Stmt, error) { return nil, fmt.Errorf("assert not reached") }

// precedence of binary operators (lower number = looser)
var binPrec = map[string]int{
	"||": 1, "&&": 2, "|": 3, "^": 4, "&": 5,
	"==": 6, "!=": 6, "<": 7, ">": 7, "<=": 7, ">=": 7,
	"<<": 8, ">>": 8,
	"+": 9, "-": 9,
	"*": 10, "/": 10, "%": 10,
}

func (p *Parser) parseExpression() (Expr, error) {
	if p.checkKW("if") {
		return p.parseIfExpr()
	}
	return p.parseBinary(0)
}

func (p *Parser) parseIfExpr() (Expr, error) {
	line := p.peek().Line
	p.advance() // if
	cond, err := p.parseBinary(0)
	if err != nil { return nil, err }
	if err := p.expectKW("then"); err != nil { return nil, err }
	thenExpr, err := p.parseExpression()
	if err != nil { return nil, err }
	var elseExpr Expr
	if p.checkKW("else") {
		p.advance()
		elseExpr, err = p.parseExpression()
		if err != nil { return nil, err }
	}
	if elseExpr == nil {
		return nil, p.errAt(p.peek(), "if expression missing else branch")
	}
	return &IfExpr{Cond: cond, Then: thenExpr, Else: elseExpr, Line: line}, nil
}

func (p *Parser) parseBinary(minPrec int) (Expr, error) {
	left, err := p.parseUnary()
	if err != nil { return nil, err }
	for {
		t := p.peek()
		if t.Type != TOK_OP { break }
		prec, ok := binPrec[t.Val]
		if !ok || prec < minPrec { break }
		op := t.Val
		p.advance()
		right, err := p.parseBinary(prec + 1)
		if err != nil { return nil, err }
		left = &Binary{Op: op, Left: left, Right: right, Line: t.Line}
	}
	return left, nil
}

func (p *Parser) parseUnary() (Expr, error) {
	t := p.peek()
	if t.Type == TOK_OP && (t.Val == "-" || t.Val == "!" || t.Val == "~" || t.Val == "+") {
		p.advance()
		operand, err := p.parseUnary()
		if err != nil { return nil, err }
		return &Unary{Op: t.Val, Operand: operand, Line: t.Line}, nil
	}
	if t.Type == TOK_KW && t.Val == "not" {
		p.advance()
		operand, err := p.parseUnary()
		if err != nil { return nil, err }
		return &Unary{Op: "!", Operand: operand, Line: t.Line}, nil
	}
	return p.parsePostfix()
}

func (p *Parser) parsePostfix() (Expr, error) {
	x, err := p.parsePrimary()
	if err != nil { return nil, err }
	for {
		if p.checkPunct("[") {
			line := p.peek().Line
			p.advance()
			idx, err := p.parseExpression()
			if err != nil { return nil, err }
			if err := p.expectPunct("]"); err != nil { return nil, err }
			x = &IndexExpr{Source: x, Index: idx, Line: line}
		} else if p.checkPunct(".") {
			line := p.peek().Line
			p.advance()
			name, err := p.expectIdent()
			if err != nil { return nil, err }
			x = &FieldAccess{Source: x, Name: name, Line: line}
		} else if p.checkPunct("{") {
			// struct literal: Name { field: expr, ... }  (spaces or commas between fields)
			// Guard: a block (`while`/`for` body, bare block) is NOT a struct
			// literal. Only consume `{` as a struct literal when the first field
			// is `Ident:`; otherwise leave it for the block parser so a trailing
			// block after a condition isn't swallowed as struct fields.
			if id, ok := x.(*Ident); ok && p.peekAt(1).Type == TOK_IDENT && p.peekAt(2).Type == TOK_PUNCT && p.peekAt(2).Val == ":" {
				line := id.Line
				p.advance() // {
				lit := &StructLit{Name: id.Name, Line: line}
				for !p.checkPunct("}") {
					fname, err := p.expectIdent()
					if err != nil { return nil, err }
					if err := p.expectPunct(":"); err != nil { return nil, err }
					fval, err := p.parseExpression()
					if err != nil { return nil, err }
					lit.Fields = append(lit.Fields, FieldInit{Name: fname, Value: fval})
					if p.checkPunct(",") { p.advance() }
				}
				if err := p.expectPunct("}"); err != nil { return nil, err }
				x = lit
				continue
			}
			break
		} else {
			break
		}
	}
	return x, nil
}

func (p *Parser) parsePrimary() (Expr, error) {
	t := p.peek()
	if t.Type == TOK_KW && t.Val == "match" {
		return p.parseMatch()
	}
	switch t.Type {
	case TOK_INT:
		p.advance()
		return &Literal{Kind: "int", Val: t.Val, Line: t.Line}, nil
	case TOK_FLOAT:
		p.advance()
		return &Literal{Kind: "float", Val: t.Val, Line: t.Line}, nil
	case TOK_STRING:
		p.advance()
		return &Literal{Kind: "string", Val: t.Val, Line: t.Line}, nil
	case TOK_KW:
		switch t.Val {
		case "true":
			p.advance(); return &Literal{Kind: "bool", Val: "true", Line: t.Line}, nil
		case "false":
			p.advance(); return &Literal{Kind: "bool", Val: "false", Line: t.Line}, nil
		case "null":
			p.advance(); return &Literal{Kind: "null", Val: "null", Line: t.Line}, nil
		}
		return nil, p.errAt(t, fmt.Sprintf("unexpected keyword %q in expression", t.Val))
	case TOK_IDENT:
		// function call?
		if p.peekAt(1).Type == TOK_PUNCT && p.peekAt(1).Val == "(" {
			name := t.Val
			p.advance() // ident
			p.advance() // (
			call := &CallExpr{Callee: name, Line: t.Line}
			if !p.checkPunct(")") {
				for {
					arg, err := p.parseExpression()
					if err != nil { return nil, err }
					call.Args = append(call.Args, arg)
					if p.checkPunct(",") { p.advance(); continue }
					break
				}
			}
			if err := p.expectPunct(")"); err != nil { return nil, err }
			return call, nil
		}
		p.advance()
		return &Ident{Name: t.Val, Line: t.Line}, nil
	case TOK_PUNCT:
		if t.Val == "(" {
			p.advance()
			e, err := p.parseExpression()
			if err != nil { return nil, err }
			if err := p.expectPunct(")"); err != nil { return nil, err }
			return e, nil
		}
		if t.Val == "[" {
			line := t.Line
			p.advance()
			lit := &ArrayLit{Line: line}
			if !p.checkPunct("]") {
				for {
					e, err := p.parseExpression()
					if err != nil { return nil, err }
					lit.Elements = append(lit.Elements, e)
					if p.checkPunct(",") { p.advance(); continue }
					break
				}
			}
			if err := p.expectPunct("]"); err != nil { return nil, err }
			return lit, nil
		}
		if t.Val == "{" {
			return nil, p.errAt(t, "struct literal expected a type name before {")
		}
	}
	// struct literal: Name { field: expr, ... } -- handled in parsePostfix via primary returning Ident then '{'?
	return nil, p.errAt(t, fmt.Sprintf("unexpected token %q in expression", t.Val))
}

// ensure imports are used
var _ = fmt.Sprintf

// parseMatch parses `match <subject> { case <pat> => <expr> case _ => <expr> ... }`.
func (p *Parser) parseMatch() (Expr, error) {
	line := p.peek().Line
	p.advance() // match
	subject, err := p.parseExpression()
	if err != nil {
		return nil, err
	}
	if err := p.expectPunct("{"); err != nil {
		return nil, err
	}
	m := &MatchExpr{Subject: subject, Line: line}
	for !p.checkPunct("}") {
		if p.checkEOF() {
			return nil, p.errAt(p.peek(), "unterminated match")
		}
		if err := p.expectKW("case"); err != nil {
			return nil, err
		}
		pat := "_"
		if p.peek().Type == TOK_IDENT && p.peek().Val == "_" {
			p.advance()
		} else {
			pe, err := p.parseExpression()
			if err != nil {
				return nil, err
			}
			pat = patternString(pe)
		}
		if err := p.expectOp("="); err != nil {
			return nil, err
		}
		if err := p.expectOp(">"); err != nil {
			return nil, err
		}
		body, err := p.parseExpression()
		if err != nil {
			return nil, err
		}
		m.Arms = append(m.Arms, MatchArm{Pattern: pat, Body: body, Line: line})
	}
	if err := p.expectPunct("}"); err != nil {
		return nil, err
	}
	return m, nil
}

func patternString(e Expr) string {
	if l, ok := e.(*Literal); ok {
		return l.Val
	}
	if u, ok := e.(*Unary); ok && u.Op == "-" {
		if l, ok := u.Operand.(*Literal); ok && l.Kind == "int" {
			return "-" + l.Val
		}
	}
	return "0"
}