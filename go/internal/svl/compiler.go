package svl

import (
	"fmt"
	"sort"
	"strings"
)

// Kind is the runtime representation kind of a value or expression.
type Kind int

const (
	KindVoid Kind = iota
	KindI32
	KindF64
	KindBool
	KindStr
	KindArr
	KindStruct
)

func (k Kind) String() string {
	switch k {
	case KindVoid:
		return "void"
	case KindI32:
		return "i32"
	case KindF64:
		return "f64"
	case KindBool:
		return "bool"
	case KindStr:
		return "str"
	case KindArr:
		return "arr"
	case KindStruct:
		return "struct"
	}
	return "?"
}

func isIntLike(k Kind) bool { return k == KindI32 || k == KindBool }

// FuncSig describes a function's parameter and result kinds.
type FuncSig struct {
	Params    []Kind
	Ret       Kind
	RetStruct string // struct name if Ret == KindStruct
	IsMain    bool
}

// StructInfo is the flat i32 layout of a struct (each field occupies 4 bytes,
// matching the reference backend).
type StructInfo struct {
	Fields     []string
	Offset     map[string]int
	Size       int
	FieldKinds map[string]Kind   // field name -> kind (KindStruct, KindI32, KindF64, etc.)
	FieldTypes map[string]string // field name -> struct type name (for nested field access)
}

// Compiler holds program indexes and per-function inference/codegen state.
type Compiler struct {
	prog    *Program
	structs map[string]*StructInfo
	funcs   map[string]*FuncDecl
	sigs    map[string]*FuncSig

	stringOffsets map[string]int
	stringOrder   []string
	heapBase      int
	usesHeap      bool

	// current-function inference/codegen state
	curNodeKind     map[Expr]Kind
	curLocals       map[string]Kind
	curKinds        map[string]Kind
	localStruct     map[string]string
	fieldOffsets    map[Expr]int
	fieldStructName map[*FieldAccess]string // struct type name for field access expressions
	structNesting   int
	lines           *strings.Builder

	// per-function snapshots
	funcLocals      map[string]map[string]Kind
	funcNodeKind    map[string]map[Expr]Kind
	funcLocalStruct map[string]map[string]string

	// scoping: resolved local names (mangle on shadow) for codegen
	identLocal   map[Expr]string
	letLocal     map[*LetStmt]string
	localKind    map[string]Kind
	localSeq     int
	scopes       []map[string]string
	loopVarLocal map[*ForStmt]string
	err          error
}

// Compile parses and compiles SVL source to a WAT module string.
func Compile(src string) (string, error) {
	prog, err := Parse(src)
	if err != nil {
		return "", err
	}
	return compileProg(prog)
}

// CompileMain compiles src and returns the WAT plus the exported entry point name.
func CompileMain(src string) (wat, entry string, err error) {
	prog, err := Parse(src)
	if err != nil {
		return "", "", err
	}
	wat, err = compileProg(prog)
	if err != nil {
		return "", "", err
	}
	return wat, prog.Name + "_main", nil
}

// isKnownNonLocal reports whether name is a global, function, or struct type
// (not a local), so the scoping pass does not flag valid references.
func (c *Compiler) isKnownNonLocal(name string) bool {
	for _, g := range c.prog.Globals {
		if g.Name == name {
			return true
		}
	}
	if _, ok := c.funcs[name]; ok {
		return true
	}
	if _, ok := c.structs[name]; ok {
		return true
	}
	switch name {
	case "int", "float", "bool", "string", "void":
		return true
	}
	return false
}

// hasReturn reports whether the block (recursing into nested blocks/loops/if/else) contains any return.
func hasReturn(b *Block) bool {
	found := false
	var walkStmt func(Stmt)
	walkStmt = func(s Stmt) {
		if found {
			return
		}
		switch x := s.(type) {
		case *ReturnStmt:
			found = true
		case *Block:
			for _, st := range x.Stmts {
				walkStmt(st)
				if found {
					return
				}
			}
		case *IfStmt:
			walkStmt(x.Then)
			if x.Else != nil {
				walkStmt(x.Else)
			}
		case *ForStmt:
			walkStmt(x.Body)
		case *WhileStmt:
			walkStmt(x.Body)
		}
	}
	if b != nil {
		for _, s := range b.Stmts {
			walkStmt(s)
			if found {
				break
			}
		}
	}
	return found
}

func compileProg(prog *Program) (string, error) {
	c := &Compiler{
		prog:            prog,
		structs:         map[string]*StructInfo{},
		funcs:           map[string]*FuncDecl{},
		sigs:            map[string]*FuncSig{},
		stringOffsets:   map[string]int{},
		fieldOffsets:    map[Expr]int{},
		fieldStructName: map[*FieldAccess]string{},
		funcLocals:      map[string]map[string]Kind{},
		funcNodeKind:    map[string]map[Expr]Kind{},
		funcLocalStruct: map[string]map[string]string{},
	}
	for _, sd := range prog.Structs {
		info := &StructInfo{Fields: []string{}, Offset: map[string]int{}, FieldKinds: map[string]Kind{}, FieldTypes: map[string]string{}}
		off := 0
		for _, f := range sd.Fields {
			info.Fields = append(info.Fields, f.Name)
			info.Offset[f.Name] = off
			fk := kindOfType(f.Type)
			info.FieldKinds[f.Name] = fk
			if fk == KindStruct && f.Type != nil {
				info.FieldTypes[f.Name] = f.Type.Name
			}
			off += 4
		}
		info.Size = off
		c.structs[sd.Name] = info
	}
	for _, f := range prog.Funcs {
		c.funcs[f.Name] = f
	}
	for _, f := range prog.Funcs {
		retKind := kindOfType(f.Return)
		sig := &FuncSig{Ret: retKind, IsMain: f.IsMain}
		if retKind == KindStruct && f.Return != nil {
			sig.RetStruct = f.Return.Name
		}
		for _, p := range f.Params {
			sig.Params = append(sig.Params, kindOfType(p.Type))
		}
		usedAsArray := map[string]bool{}
		scanArrayUses(f.Body, usedAsArray)
		for i, p := range f.Params {
			if usedAsArray[p.Name] && isIntLike(sig.Params[i]) {
				sig.Params[i] = KindArr
			}
		}
		c.sigs[f.Name] = sig
	}
	c.assignStrings()
	for _, f := range prog.Funcs {
		if err := c.inferFunc(f); err != nil {
			return "", err
		}
	}
	// Validate scoping (unresolved idents) and implicit returns before codegen,
	// so the compiler rejects them cleanly instead of emitting invalid WAT.
	for _, f := range prog.Funcs {
		c.prepareFunction(f)
		if c.err != nil {
			return "", c.err
		}
		if kindOfType(f.Return) != KindVoid && !hasReturn(f.Body) {
			return "", fmt.Errorf("non-void function %q must return a value (use 'return')", f.Name)
		}
	}
	return c.generateWAT(), nil
}

func kindOfType(t *Type) Kind {
	if t == nil {
		return KindVoid
	}
	switch t.Kind {
	case "int":
		return KindI32
	case "float":
		return KindF64
	case "bool":
		return KindBool
	case "string":
		return KindStr
	case "void":
		return KindVoid
	case "struct":
		return KindStruct
	}
	return KindI32
}

// scanArrayUses marks identifiers used as the source of an index expression.
func scanArrayUses(b *Block, into map[string]bool) {
	if b == nil {
		return
	}
	for _, s := range b.Stmts {
		switch st := s.(type) {
		case *LetStmt:
			collectArrayUses(st.Value, into)
		case *AssignStmt:
			collectArrayUses(st.Value, into)
			if ix, ok := st.Target.(*IndexExpr); ok {
				if id, ok := ix.Source.(*Ident); ok {
					into[id.Name] = true
				}
			}
			collectArrayUses(st.Target, into)
		case *IfStmt:
			collectArrayUses(st.Cond, into)
			scanArrayUses(st.Then, into)
			if st.Else != nil {
				switch e := st.Else.(type) {
				case *Block:
					scanArrayUses(e, into)
				case *IfStmt:
					scanArrayUsesSt(e, into)
				}
			}
		case *WhileStmt:
			collectArrayUses(st.Cond, into)
			scanArrayUses(st.Body, into)
		case *ForStmt:
			scanArrayUses(st.Body, into)
		case *ReturnStmt:
			if st.Value != nil {
				collectArrayUses(st.Value, into)
			}
		case *ExprStmt:
			collectArrayUses(st.Expr, into)
		case *BlockStmt:
			scanArrayUses(st.Block, into)
		case *AssertStmt:
			collectArrayUses(st.Cond, into)
		}
	}
}

func scanArrayUsesSt(s Stmt, into map[string]bool) {
	switch st := s.(type) {
	case *IfStmt:
		collectArrayUses(st.Cond, into)
		scanArrayUses(st.Then, into)
		if st.Else != nil {
			switch e := st.Else.(type) {
			case *Block:
				scanArrayUses(e, into)
			case *IfStmt:
				scanArrayUsesSt(e, into)
			}
		}
	case *WhileStmt:
		collectArrayUses(st.Cond, into)
		scanArrayUses(st.Body, into)
	case *ForStmt:
		scanArrayUses(st.Body, into)
	case *BlockStmt:
		scanArrayUses(st.Block, into)
	}
}

func collectArrayUses(e Expr, into map[string]bool) {
	if e == nil {
		return
	}
	switch x := e.(type) {
	case *IndexExpr:
		if id, ok := x.Source.(*Ident); ok {
			into[id.Name] = true
		}
		collectArrayUses(x.Source, into)
		collectArrayUses(x.Index, into)
	case *FieldAccess:
		collectArrayUses(x.Source, into)
	case *Binary:
		collectArrayUses(x.Left, into)
		collectArrayUses(x.Right, into)
	case *Unary:
		collectArrayUses(x.Operand, into)
	case *IfExpr:
		collectArrayUses(x.Cond, into)
		collectArrayUses(x.Then, into)
		collectArrayUses(x.Else, into)
	case *CallExpr:
		for _, a := range x.Args {
			collectArrayUses(a, into)
		}
	case *ArrayLit:
		for _, el := range x.Elements {
			collectArrayUses(el, into)
		}
	case *StructLit:
		for _, f := range x.Fields {
			collectArrayUses(f.Value, into)
		}
	case *MatchExpr:
		collectArrayUses(x.Subject, into)
		for _, ar := range x.Arms {
			collectArrayUses(ar.Body, into)
		}
	}
}

// assignStrings assigns data offsets to string literals in deterministic order.
func (c *Compiler) assignStrings() {
	seen := map[string]bool{}
	var collect func(e Expr)
	collect = func(e Expr) {
		if e == nil {
			return
		}
		switch x := e.(type) {
		case *Literal:
			if x.Kind == "string" && !seen[x.Val] {
				seen[x.Val] = true
				c.stringOrder = append(c.stringOrder, x.Val)
			}
		case *Unary:
			collect(x.Operand)
		case *Binary:
			collect(x.Left)
			collect(x.Right)
		case *IfExpr:
			collect(x.Cond)
			collect(x.Then)
			collect(x.Else)
		case *CallExpr:
			for _, a := range x.Args {
				collect(a)
			}
		case *IndexExpr:
			collect(x.Source)
			collect(x.Index)
		case *FieldAccess:
			collect(x.Source)
		case *ArrayLit:
			for _, el := range x.Elements {
				collect(el)
			}
		case *StructLit:
			for _, f := range x.Fields {
				collect(f.Value)
			}
		case *MatchExpr:
			collect(x.Subject)
			for _, ar := range x.Arms {
				collect(ar.Body)
			}
		}
	}
	var walkBlock func(b *Block)
	var walkBlockStmt func(s Stmt)
	walkBlock = func(b *Block) {
		if b == nil {
			return
		}
		for _, s := range b.Stmts {
			switch st := s.(type) {
			case *LetStmt:
				collect(st.Value)
			case *AssignStmt:
				collect(st.Value)
				collect(st.Target)
			case *ExprStmt:
				collect(st.Expr)
			case *IfStmt:
				collect(st.Cond)
				walkBlock(st.Then)
				if st.Else != nil {
					switch e := st.Else.(type) {
					case *Block:
						walkBlock(e)
					case *IfStmt:
						walkBlockStmt(e)
					}
				}
			case *WhileStmt:
				collect(st.Cond)
				walkBlock(st.Body)
			case *ForStmt:
				if st.Start != nil {
					collect(st.Start)
				}
				if st.End != nil {
					collect(st.End)
				}
				if st.Iterable != nil {
					collect(st.Iterable)
				}
				walkBlock(st.Body)
			case *ReturnStmt:
				if st.Value != nil {
					collect(st.Value)
				}
			case *AssertStmt:
				collect(st.Cond)
			case *BlockStmt:
				walkBlock(st.Block)
			}
		}
	}
	walkBlockStmt = func(s Stmt) {
		switch st := s.(type) {
		case *IfStmt:
			collect(st.Cond)
			walkBlock(st.Then)
			if st.Else != nil {
				switch e := st.Else.(type) {
				case *Block:
					walkBlock(e)
				case *IfStmt:
					walkBlockStmt(e)
				}
			}
		case *WhileStmt:
			collect(st.Cond)
			walkBlock(st.Body)
		case *ForStmt:
			if st.Start != nil {
				collect(st.Start)
			}
			if st.End != nil {
				collect(st.End)
			}
			if st.Iterable != nil {
				collect(st.Iterable)
			}
			walkBlock(st.Body)
		case *BlockStmt:
			walkBlock(st.Block)
		}
	}
	for _, f := range c.prog.Funcs {
		walkBlock(f.Body)
	}
	for _, g := range c.prog.Globals {
		collect(g.Value)
	}
	off := 0
	for _, s := range c.stringOrder {
		c.stringOffsets[s] = off
		off += 4 + len([]byte(s))
		off = (off + 7) / 8 * 8
	}
	c.heapBase = off
}

func (c *Compiler) inferFunc(f *FuncDecl) error {
	c.curNodeKind = map[Expr]Kind{}
	c.curLocals = map[string]Kind{}
	c.localStruct = map[string]string{}
	for i, p := range f.Params {
		c.curLocals[p.Name] = c.sigs[f.Name].Params[i]
		if p.Type != nil && p.Type.Kind == "struct" {
			c.localStruct[p.Name] = p.Type.Name
		}
	}
	if err := c.inferBlock(f.Body); err != nil {
		return err
	}
	fl := map[string]Kind{}
	for name, k := range c.curLocals {
		isParam := false
		for _, p := range f.Params {
			if p.Name == name {
				isParam = true
				break
			}
		}
		if !isParam {
			fl[name] = k
		}
	}
	c.funcLocals[f.Name] = fl
	c.funcNodeKind[f.Name] = c.curNodeKind
	c.funcLocalStruct[f.Name] = c.localStruct
	return nil
}

func (c *Compiler) inferBlock(b *Block) error {
	if b == nil {
		return nil
	}
	for _, s := range b.Stmts {
		if err := c.inferStmt(s); err != nil {
			return err
		}
	}
	return nil
}

func (c *Compiler) inferStmt(s Stmt) error {
	switch st := s.(type) {
	case *LetStmt:
		k, err := c.inferExpr(st.Value)
		if err != nil {
			return err
		}
		if st.TypeAnn != nil && st.TypeAnn.Kind == "struct" {
			c.curLocals[st.Name] = KindStruct
			c.localStruct[st.Name] = st.TypeAnn.Name
		} else {
			c.curLocals[st.Name] = k
			if k == KindStruct {
				// determine struct name from the value
				switch v := st.Value.(type) {
				case *StructLit:
					c.localStruct[st.Name] = v.Name
				case *CallExpr:
					if ann := st.TypeAnn; ann != nil && ann.Kind == "struct" {
						c.localStruct[st.Name] = ann.Name
					} else if sig, ok := c.sigs[v.Callee]; ok && sig.Ret == KindStruct {
						c.localStruct[st.Name] = sig.RetStruct
					}
				}
			}
		}
	case *AssignStmt:
		if _, err := c.inferExpr(st.Value); err != nil {
			return err
		}
		if fa, ok := st.Target.(*FieldAccess); ok {
			// populate fieldOffsets for the target so compound assigns use the
			// correct field offset (otherwise it defaults to 0 and clobbers field 1)
			if _, err := c.inferExpr(fa); err != nil {
				return err
			}
		}
		if err := c.checkAssignTarget(st.Target); err != nil {
			return err
		}
	case *ExprStmt:
		_, err := c.inferExpr(st.Expr)
		return err
	case *IfStmt:
		if _, err := c.inferExpr(st.Cond); err != nil {
			return err
		}
		if err := c.inferBlock(st.Then); err != nil {
			return err
		}
		if st.Else != nil {
			switch e := st.Else.(type) {
			case *Block:
				if err := c.inferBlock(e); err != nil {
					return err
				}
			case *IfStmt:
				if err := c.inferStmt(e); err != nil {
					return err
				}
			}
		}
	case *WhileStmt:
		if _, err := c.inferExpr(st.Cond); err != nil {
			return err
		}
		return c.inferBlock(st.Body)
	case *ForStmt:
		if st.IsArray {
			if _, err := c.inferExpr(st.Iterable); err != nil {
				return err
			}
			c.curLocals[st.Var] = KindI32
		} else {
			if _, err := c.inferExpr(st.Start); err != nil {
				return err
			}
			if _, err := c.inferExpr(st.End); err != nil {
				return err
			}
			c.curLocals[st.Var] = KindI32
		}
		return c.inferBlock(st.Body)
	case *ReturnStmt:
		if st.Value != nil {
			_, err := c.inferExpr(st.Value)
			return err
		}
	case *AssertStmt:
		_, err := c.inferExpr(st.Cond)
		return err
	case *BlockStmt:
		return c.inferBlock(st.Block)
	case *BreakStmt, *ContinueStmt:
	}
	return nil
}

func (c *Compiler) checkAssignTarget(t Expr) error {
	switch x := t.(type) {
	case *Ident:
		if _, ok := c.curLocals[x.Name]; !ok {
			if _, isFunc := c.funcs[x.Name]; isFunc {
				return fmt.Errorf("cannot assign to function %q", x.Name)
			}
		}
	case *IndexExpr:
		if _, isField := x.Source.(*FieldAccess); isField {
			// struct field holding an array, e.g. g.cells[i] = v
			_, err := c.inferExpr(x)
			return err
		}
		id, ok := x.Source.(*Ident)
		if !ok {
			return fmt.Errorf("complex index assignment target not supported")
		}
		k, ok := c.curLocals[id.Name]
		if !ok {
			return fmt.Errorf("assignment to unknown variable %q", id.Name)
		}
		if k != KindArr {
			return fmt.Errorf("cannot index non-array variable %q", id.Name)
		}
		if _, err := c.inferExpr(x.Index); err != nil {
			return err
		}
	case *FieldAccess:
		id, ok := x.Source.(*Ident)
		if !ok {
			return fmt.Errorf("complex field assignment target not supported")
		}
		if _, ok := c.curLocals[id.Name]; !ok {
			return fmt.Errorf("assignment to unknown variable %q", id.Name)
		}
		if _, err := c.inferExpr(x.Source); err != nil {
			return err
		}
	default:
		return fmt.Errorf("invalid assignment target")
	}
	return nil
}

func (c *Compiler) inferExpr(e Expr) (Kind, error) {
	if k, ok := c.curNodeKind[e]; ok {
		return k, nil
	}
	var k Kind
	var err error
	switch x := e.(type) {
	case *Literal:
		switch x.Kind {
		case "int":
			k = KindI32
		case "float":
			k = KindF64
		case "bool":
			k = KindBool
		case "string":
			k = KindStr
		case "null":
			k = KindI32
		}
	case *Ident:
		if kk, ok := c.curLocals[x.Name]; ok {
			k = kk
		} else if _, isFunc := c.funcs[x.Name]; isFunc {
			return 0, fmt.Errorf("identifier %q is a function; did you mean to call it?", x.Name)
		} else if gt := c.globalType(x.Name); gt != nil {
			k = kindOfType(gt)
		} else {
			return 0, fmt.Errorf("unknown identifier %q", x.Name)
		}
	case *Unary:
		ok, err := c.inferExpr(x.Operand)
		if err != nil {
			return 0, err
		}
		switch x.Op {
		case "!":
			k = KindBool
		case "~":
			k = KindI32
		case "-":
			if ok == KindF64 {
				k = KindF64
			} else {
				k = KindI32
			}
		case "+":
			k = ok
		}
	case *Binary:
		lk, err := c.inferExpr(x.Left)
		if err != nil {
			return 0, err
		}
		rk, err := c.inferExpr(x.Right)
		if err != nil {
			return 0, err
		}
		k, err = c.binaryKind(x.Op, lk, rk, x.Line)
		if err != nil {
			return 0, err
		}
	case *IfExpr:
		if _, err := c.inferExpr(x.Cond); err != nil {
			return 0, err
		}
		tk, err := c.inferExpr(x.Then)
		if err != nil {
			return 0, err
		}
		if _, err := c.inferExpr(x.Else); err != nil {
			return 0, err
		}
		k = tk
	case *CallExpr:
		// infer arguments so their kinds (e.g. string vs int for print) are recorded
		for _, a := range x.Args {
			if _, err := c.inferExpr(a); err != nil {
				return 0, err
			}
		}
		k, err = c.callKind(x)
		if err != nil {
			return 0, err
		}
	case *IndexExpr:
		sk, err := c.inferExpr(x.Source)
		if err != nil {
			return 0, err
		}
		if _, err := c.inferExpr(x.Index); err != nil {
			return 0, err
		}
		if sk != KindArr {
			if _, isField := x.Source.(*FieldAccess); !isField {
				return 0, fmt.Errorf("index expression on non-array value")
			}
			// A struct field holding an array (e.g. g.cells) is indexed as an
			// array; emitIndexAddr loads the field (the array pointer) and
			// indexes it with a length header.
		}
		k = KindI32
	case *FieldAccess:
		sk, err := c.inferExpr(x.Source)
		if err != nil {
			return 0, err
		}
		if sk != KindStruct {
			return 0, fmt.Errorf("field access on non-struct value")
		}
		sname := ""
		if id, ok := x.Source.(*Ident); ok {
			sname = c.localStruct[id.Name]
		}
		if sl, ok := x.Source.(*StructLit); ok {
			sname = sl.Name
		}
		// Handle function call returns (e.g., create_track().field)
		if cl, ok := x.Source.(*CallExpr); ok {
			if sig, ok := c.sigs[cl.Callee]; ok && sig.Ret == KindStruct {
				sname = sig.RetStruct
			}
		}
		// Handle nested field access (e.g., t.start.x)
		if fa, ok := x.Source.(*FieldAccess); ok {
			// Recursively get the struct name of the inner field access
			innerSname := c.fieldStructName[fa]
			if innerSname != "" {
				sname = innerSname
			}
		}
		if sname == "" {
			return 0, fmt.Errorf("cannot resolve struct type for field access")
		}
		si, ok := c.structs[sname]
		if !ok {
			return 0, fmt.Errorf("unknown struct %q", sname)
		}
		off, ok := si.Offset[x.Name]
		if !ok {
			return 0, fmt.Errorf("struct %q has no field %q", sname, x.Name)
		}
		c.fieldOffsets[x] = off
		// Track the struct type of this field access for nested access
		if ft, ok := si.FieldTypes[x.Name]; ok {
			c.fieldStructName[x] = ft
		}
		// Return the field's kind
		if fk, ok := si.FieldKinds[x.Name]; ok {
			k = fk
		} else {
			k = KindI32
		}
	case *ArrayLit:
		for _, el := range x.Elements {
			if _, err := c.inferExpr(el); err != nil {
				return 0, err
			}
		}
		k = KindArr
	case *StructLit:
		si, ok := c.structs[x.Name]
		if !ok {
			return 0, fmt.Errorf("unknown struct %q", x.Name)
		}
		provided := map[string]bool{}
		for _, f := range x.Fields {
			if _, err := c.inferExpr(f.Value); err != nil {
				return 0, err
			}
			if _, ok := si.Offset[f.Name]; !ok {
				return 0, fmt.Errorf("struct %q has no field %q", x.Name, f.Name)
			}
			provided[f.Name] = true
		}
		for _, fn := range si.Fields {
			if !provided[fn] {
				return 0, fmt.Errorf("struct literal %q missing field %q", x.Name, fn)
			}
		}
		k = KindStruct
	case *MatchExpr:
		if _, err := c.inferExpr(x.Subject); err != nil {
			return 0, err
		}
		for _, ar := range x.Arms {
			k, err = c.inferExpr(ar.Body)
			if err != nil {
				return 0, err
			}
		}
	default:
		return 0, fmt.Errorf("cannot infer kind of expression")
	}
	c.curNodeKind[e] = k
	return k, nil
}

func (c *Compiler) callKind(call *CallExpr) (Kind, error) {
	switch call.Callee {
	case "len":
		if len(call.Args) != 1 {
			return 0, fmt.Errorf("len takes 1 argument")
		}
		ak, err := c.inferExpr(call.Args[0])
		if err != nil {
			return 0, err
		}
		if ak != KindArr && ak != KindStr {
			return 0, fmt.Errorf("len() argument is not an array or string")
		}
		return KindI32, nil
	case "zeros":
		if len(call.Args) != 1 {
			return 0, fmt.Errorf("zeros takes 1 argument")
		}
		if _, err := c.inferExpr(call.Args[0]); err != nil {
			return 0, err
		}
		return KindArr, nil
	case "free":
		return KindVoid, nil
	case "str_at":
		if len(call.Args) != 2 {
			return 0, fmt.Errorf("str_at takes 2 arguments")
		}
		return KindI32, nil
	case "str_len":
		if len(call.Args) != 1 {
			return 0, fmt.Errorf("str_len takes 1 argument")
		}
		return KindI32, nil
	case "str_concat":
		if len(call.Args) != 2 {
			return 0, fmt.Errorf("str_concat takes 2 arguments")
		}
		return KindStr, nil
	case "str_int":
		if len(call.Args) != 1 {
			return 0, fmt.Errorf("str_int takes 1 argument")
		}
		return KindStr, nil
	case "print", "print_int", "putc", "read_key", "clear", "malloc", "iterator_next", "await":
		return KindVoid, nil
	}
	if sig, ok := c.sigs[call.Callee]; ok {
		return sig.Ret, nil
	}
	return 0, fmt.Errorf("unknown function %q", call.Callee)
}

func (c *Compiler) binaryKind(op string, l, r Kind, line int) (Kind, error) {
	if op == "&&" || op == "||" {
		return KindI32, nil
	}
	if op == "==" || op == "!=" || op == "<" || op == ">" || op == "<=" || op == ">=" {
		return KindI32, nil
	}
	if op == "&" || op == "|" || op == "^" || op == "<<" || op == ">>" {
		if !isIntLike(l) || !isIntLike(r) {
			return 0, fmt.Errorf("bitwise operator %q on non-integer operands (line %d)", op, line)
		}
		return KindI32, nil
	}
	lf, rf := l == KindF64, r == KindF64
	if lf || rf {
		if !(lf && rf) {
			return 0, fmt.Errorf("cannot apply %q to mixed int/float operands (line %d)", op, line)
		}
		if op == "%" {
			return 0, fmt.Errorf("float remainder not supported (line %d)", line)
		}
		return KindF64, nil
	}
	if op == "+" || op == "-" || op == "*" || op == "/" || op == "%" {
		return KindI32, nil
	}
	return 0, fmt.Errorf("unsupported binary operator %q (line %d)", op, line)
}

func (c *Compiler) globalType(name string) *Type {
	for _, g := range c.prog.Globals {
		if g.Name == name {
			return g.Type
		}
	}
	return nil
}

// ------------------------- codegen -------------------------

func wasmValType(k Kind) string {
	if k == KindF64 {
		return "f64"
	}
	return "i32"
}

func (c *Compiler) generateWAT() string {
	usedHosts := map[string]bool{}
	for _, f := range c.prog.Funcs {
		collectHosts(f.Body, usedHosts)
	}
	c.usesHeap = false
	for _, f := range c.prog.Funcs {
		if bodyUsesHeap(f.Body) {
			c.usesHeap = true
		}
	}
	heapBase := c.heapBase
	if !c.usesHeap {
		heapBase = 0
	}

	var b strings.Builder
	b.WriteString("(module\n")

	type hostSig struct{ params, result string }
	hostSigs := map[string]hostSig{
		"print":         {"i32 i32", ""},
		"print_int":     {"i32", ""},
		"putc":          {"i32", ""},
		"read_key":      {"", "i32"},
		"clear":         {"", ""},
		"malloc":        {"i32", "i32"},
		"iterator_next": {"i32", "i32"},
		"await":         {"i32", "i32"},
		"str_at":        {"i32 i32", "i32"},
		"str_len":       {"i32", "i32"},
	}
	for _, h := range []string{"print", "print_int", "putc", "read_key", "clear", "malloc", "iterator_next", "await", "str_at", "str_len"} {
		if !usedHosts[h] {
			continue
		}
		hs := hostSigs[h]
		switch {
		case hs.params == "" && hs.result == "":
			fmt.Fprintf(&b, "  (import \"env\" \"%s\" (func $%s))\n", h, h)
		case hs.params == "":
			fmt.Fprintf(&b, "  (import \"env\" \"%s\" (func $%s (result %s)))\n", h, h, hs.result)
		case hs.result == "":
			fmt.Fprintf(&b, "  (import \"env\" \"%s\" (func $%s (param %s)))\n", h, h, hs.params)
		default:
			fmt.Fprintf(&b, "  (import \"env\" \"%s\" (func $%s (param %s) (result %s)))\n", h, h, hs.params, hs.result)
		}
	}

	for _, g := range c.prog.Globals {
		vt := "i32"
		if g.Type != nil && g.Type.Kind == "float" {
			vt = "f64"
		}
		val := constExpr(g.Value)
		if g.Const {
			fmt.Fprintf(&b, "  (global $%s %s (%s))\n", g.Name, vt, val)
		} else {
			fmt.Fprintf(&b, "  (global $%s (mut %s) (%s))\n", g.Name, vt, val)
		}
	}

	if c.usesHeap {
		fmt.Fprintf(&b, "  (global $heap (mut i32) (i32.const %d))\n", heapBase)
		b.WriteString("  (global $free_list (mut i32) (i32.const -1))\n")
		b.WriteString("  (func $alloc (param $n i32) (result i32)\n")
		b.WriteString("    (local $need i32) (local $p i32)\n")
		b.WriteString("    local.get $n\n    i32.const 4\n    i32.add\n    local.set $need\n")
		b.WriteString("    global.get $heap\n    local.set $p\n")
		b.WriteString("    local.get $p\n    local.get $need\n    i32.add\n    memory.size\n    i32.const 65536\n    i32.mul\n    i32.gt_u\n    if\n      local.get $p\n      local.get $need\n      i32.add\n      memory.size\n      i32.const 65536\n      i32.mul\n      i32.sub\n      i32.const 65535\n      i32.add\n      i32.const 65536\n      i32.div_u\n      memory.grow\n      i32.const -1\n      i32.eq\n      if\n        unreachable\n      end\n    end\n")
		b.WriteString("    local.get $p\n    local.get $need\n    i32.store\n")
		b.WriteString("    local.get $p\n    local.get $need\n    i32.add\n    global.set $heap\n")
		b.WriteString("    local.get $p\n    i32.const 4\n    i32.add\n  )\n")
		b.WriteString("  (func $free (param $payload i32))\n")
		fmt.Fprintf(&b, "  (func $heap_reset\n    i32.const %d\n    global.set $heap\n    i32.const -1\n    global.set $free_list\n  )\n", heapBase)
	}

	for _, f := range c.prog.Funcs {
		c.generateFunction(&b, f)
	}

	fmt.Fprintf(&b, "  (memory %d)\n", boolInt(c.usesHeap, 16, 1))
	for _, s := range c.stringOrder {
		off := c.stringOffsets[s]
		n := len([]byte(s))
		payload := make([]byte, 4+n)
		payload[0] = byte(n)
		payload[1] = byte(n >> 8)
		payload[2] = byte(n >> 16)
		payload[3] = byte(n >> 24)
		copy(payload[4:], []byte(s))
		hex := ""
		for _, by := range payload {
			hex += fmt.Sprintf("\\%02x", by)
		}
		fmt.Fprintf(&b, "  (data (i32.const %d) \"%s\")\n", off, hex)
	}
	fmt.Fprintf(&b, "  (export \"memory\" (memory 0))\n")
	fmt.Fprintf(&b, "  (export \"%s_main\" (func $fmain))\n", c.prog.Name)
	b.WriteString(")\n")
	return b.String()
}

func boolInt(b bool, a, c int) int {
	if b {
		return a
	}
	return c
}

// generateFunction emits one WAT function into b.
func (c *Compiler) generateFunction(b *strings.Builder, f *FuncDecl) {
	c.curNodeKind = c.funcNodeKind[f.Name]
	c.curLocals = c.funcLocals[f.Name]
	c.localStruct = c.funcLocalStruct[f.Name]
	kinds := map[string]Kind{}
	for i, p := range f.Params {
		kinds[p.Name] = c.sigs[f.Name].Params[i]
	}
	for k, v := range c.curLocals {
		kinds[k] = v
	}
	c.curKinds = kinds
	c.prepareFunction(f)
	paramNames := map[string]bool{}
	for _, p := range f.Params {
		paramNames[p.Name] = true
	}

	ret := kindOfType(f.Return)
	internal := "$f" + f.Name

	var params []string
	for i, p := range f.Params {
		params = append(params, fmt.Sprintf("(param $%s %s)", p.Name, wasmValType(c.sigs[f.Name].Params[i])))
	}
	var results []string
	if ret != KindVoid {
		results = append(results, wasmValType(ret))
	}
	var locals []string
	// Reserved compiler scratch locals, emitted as $svl-scN / $svl-sfN.
	// The hyphen cannot appear in an SVL identifier, so these can never
	// collide with any user local (no naming convention to remember).
	for i := 0; i < 16; i++ {
		locals = append(locals, fmt.Sprintf("(local $svl-sc%d i32)", i))
	}
	for i := 0; i < 4; i++ {
		locals = append(locals, fmt.Sprintf("(local $svl-sf%d f64)", i))
	}
	localNames := make([]string, 0, len(c.localKind))
	for name := range c.localKind {
		if !paramNames[name] {
			localNames = append(localNames, name)
		}
	}
	sort.Strings(localNames)
	for _, name := range localNames {
		locals = append(locals, fmt.Sprintf("(local $%s %s)", name, wasmValType(c.localKind[name])))
	}

	fmt.Fprintf(b, "  (func %s", internal)
	for i, p := range f.Params {
		fmt.Fprintf(b, " (param $%s %s)", p.Name, wasmValType(c.sigs[f.Name].Params[i]))
	}
	for _, r := range results {
		fmt.Fprintf(b, " (result %s)", r)
	}
	if len(locals) > 0 {
		b.WriteString(" ")
		b.WriteString(strings.Join(locals, " "))
	}
	b.WriteString("\n")
	if c.usesHeap && f.IsMain {
		b.WriteString("    call $heap_reset\n")
	}
	c.lines = b
	c.genBlock(f.Body)
	// A trailing if-statement whose branches all return leaves the WASM
	// validator wanting the function's result on the stack at the function
	// end, even though control cannot fall through. Emit unreachable so the
	// function end is explicitly unreachable.
	if ret != KindVoid && len(f.Body.Stmts) > 0 {
		if last, ok := f.Body.Stmts[len(f.Body.Stmts)-1].(*IfStmt); ok {
			if endsInReturnStmt(last.Then) && endsInReturnStmt(last.Else) {
				c.lines.WriteString("  unreachable\n")
			}
		}
	}
	b.WriteString("  )\n")
}

func endsInReturnBlock(b *Block) bool {
	if b == nil || len(b.Stmts) == 0 {
		return false
	}
	return endsInReturnStmt(b.Stmts[len(b.Stmts)-1])
}

func endsInReturnStmt(s Stmt) bool {
	switch x := s.(type) {
	case *ReturnStmt:
		return true
	case *Block:
		return endsInReturnBlock(x)
	case *IfStmt:
		return endsInReturnStmt(x.Then) && endsInReturnStmt(x.Else)
	}
	return false
}

// ---- scoping pre-pass: resolve every let/Ident to a local, mangling on shadow ----

func (c *Compiler) curScope() map[string]string { return c.scopes[len(c.scopes)-1] }

func (c *Compiler) resolveLocal(name string) (string, bool) {
	for i := len(c.scopes) - 1; i >= 0; i-- {
		if ln, ok := c.scopes[i][name]; ok {
			return ln, true
		}
	}
	return "", false
}

func (c *Compiler) nameInScopes(name string) bool {
	for _, s := range c.scopes {
		if _, ok := s[name]; ok {
			return true
		}
	}
	return false
}

// allocLocal binds name in the current scope to a local, mangling when the name
// is already in scope (shadowing or same-scope re-declaration) so the outer
// binding is preserved.
func (c *Compiler) allocLocal(name string, k Kind, sname string) string {
	if c.nameInScopes(name) {
		c.localSeq++
		for {
			cand := fmt.Sprintf("%s$v%d", name, c.localSeq)
			if _, taken := c.localKind[cand]; !taken {
				c.curScope()[name] = cand
				c.localKind[cand] = k
				return cand
			}
			c.localSeq++
		}
	}
	c.curScope()[name] = name
	c.localKind[name] = k
	return name
}

func (c *Compiler) prepareFunction(f *FuncDecl) {
	c.identLocal = map[Expr]string{}
	c.letLocal = map[*LetStmt]string{}
	c.localKind = map[string]Kind{}
	c.localSeq = 0
	c.loopVarLocal = map[*ForStmt]string{}
	c.scopes = []map[string]string{{}}
	for i, p := range f.Params {
		ln := p.Name
		c.scopes[0][p.Name] = ln
		c.localKind[ln] = c.sigs[f.Name].Params[i]
	}
	c.walkStmts(f.Body.Stmts)
}

func (c *Compiler) walkStmts(stmts []Stmt) {
	for _, s := range stmts {
		c.walkStmt(s)
	}
}

func (c *Compiler) walkStmt(s Stmt) {
	switch st := s.(type) {
	case *LetStmt:
		k := c.curNodeKind[st.Value]
		if st.TypeAnn != nil && st.TypeAnn.Kind == "struct" {
			c.letLocal[st] = c.allocLocal(st.Name, KindStruct, st.TypeAnn.Name)
		} else if k == KindStruct {
			sname := ""
			if v, ok := st.Value.(*StructLit); ok {
				sname = v.Name
			} else if ci, ok := st.Value.(*CallExpr); ok {
				_ = ci
			}
			c.letLocal[st] = c.allocLocal(st.Name, KindStruct, sname)
		} else {
			c.letLocal[st] = c.allocLocal(st.Name, k, "")
		}
	case *AssignStmt:
		c.walkExpr(st.Value)
		c.walkExpr(st.Target)
	case *ExprStmt:
		c.walkExpr(st.Expr)
	case *IfStmt:
		c.walkExpr(st.Cond)
		c.walkBlockScope(st.Then)
		if st.Else != nil {
			c.walkElseScope(st.Else)
		}
	case *WhileStmt:
		c.walkExpr(st.Cond)
		c.walkBlockScope(st.Body)
	case *ForStmt:
		// start/end/iterable are evaluated in the outer scope; the loop var is
		// a fresh local in a nested scope for the body.
		c.walkExpr(st.Start)
		c.walkExpr(st.End)
		if st.Iterable != nil {
			c.walkExpr(st.Iterable)
		}
		c.scopes = append(c.scopes, map[string]string{})
		vln := c.allocLocal(st.Var, KindI32, "")
		c.loopVarLocal[st] = vln
		c.walkStmts(st.Body.Stmts)
		c.scopes = c.scopes[:len(c.scopes)-1]
	case *BlockStmt:
		c.walkBlockScope(st.Block)
	case *ReturnStmt:
		if st.Value != nil {
			c.walkExpr(st.Value)
		}
	case *AssertStmt:
		c.walkExpr(st.Cond)
	case *BreakStmt, *ContinueStmt:
	}
}

func (c *Compiler) walkBlockScope(b *Block) {
	if b == nil {
		return
	}
	c.scopes = append(c.scopes, map[string]string{})
	c.walkStmts(b.Stmts)
	c.scopes = c.scopes[:len(c.scopes)-1]
}

func (c *Compiler) walkElseScope(e Stmt) {
	switch x := e.(type) {
	case *Block:
		c.walkBlockScope(x)
	case *IfStmt:
		c.scopes = append(c.scopes, map[string]string{})
		c.walkExpr(x.Cond)
		c.walkBlockScope(x.Then)
		if x.Else != nil {
			c.walkElseScope(x.Else)
		}
		c.scopes = c.scopes[:len(c.scopes)-1]
	}
}

func (c *Compiler) walkExpr(e Expr) {
	if e == nil {
		return
	}
	switch x := e.(type) {
	case *Ident:
		if ln, ok := c.resolveLocal(x.Name); ok {
			c.identLocal[x] = ln
		} else if !c.isKnownNonLocal(x.Name) {
			c.err = fmt.Errorf("unknown identifier %q", x.Name)
		}
	case *Binary:
		c.walkExpr(x.Left)
		c.walkExpr(x.Right)
	case *Unary:
		c.walkExpr(x.Operand)
	case *IndexExpr:
		c.walkExpr(x.Source)
		c.walkExpr(x.Index)
	case *FieldAccess:
		c.walkExpr(x.Source)
	case *CallExpr:
		for _, a := range x.Args {
			c.walkExpr(a)
		}
	case *ArrayLit:
		for _, el := range x.Elements {
			c.walkExpr(el)
		}
	case *StructLit:
		for _, fld := range x.Fields {
			c.walkExpr(fld.Value)
		}
	case *MatchExpr:
		c.walkExpr(x.Subject)
		for _, ar := range x.Arms {
			c.walkExpr(ar.Body)
		}
	case *IfExpr:
		c.walkExpr(x.Cond)
		c.walkExpr(x.Then)
		c.walkExpr(x.Else)
	}
}

// genBlock emits statements into c.lines.
func (c *Compiler) genBlock(b *Block) {
	if b == nil {
		return
	}
	for _, s := range b.Stmts {
		c.genStmt(s)
	}
}

func (c *Compiler) genStmt(s Stmt) {
	switch st := s.(type) {
	case *LetStmt:
		c.genExpr(st.Value)
		ln := c.letLocal[st]
		if ln == "" {
			ln = st.Name
		}
		fmt.Fprintf(c.lines, "local.set $%s\n", ln)
	case *AssignStmt:
		c.genAssign(st)
	case *ExprStmt:
		c.genExpr(st.Expr)
		if k, ok := c.curNodeKind[st.Expr]; ok && k != KindVoid {
			c.lines.WriteString("drop\n")
		}
	case *IfStmt:
		c.genExpr(st.Cond)
		c.lines.WriteString("if\n")
		c.genBlock(st.Then)
		if st.Else != nil {
			c.lines.WriteString("else\n")
			c.genElse(st.Else)
		}
		c.lines.WriteString("end\n")
	case *WhileStmt:
		c.lines.WriteString("block $done\n  loop $loop\n")
		c.genExpr(st.Cond)
		c.lines.WriteString("i32.eqz br_if $done\n")
		c.genBlock(st.Body)
		c.lines.WriteString("br $loop\n  end\nend\n")
	case *ForStmt:
		c.genFor(st)
	case *ReturnStmt:
		if st.Value != nil {
			c.genExpr(st.Value)
		}
		c.lines.WriteString("return\n")
	case *AssertStmt:
		c.genExpr(st.Cond)
		c.lines.WriteString("i32.eqz if unreachable end\n")
	case *BreakStmt:
		c.lines.WriteString("br $done\n")
	case *ContinueStmt:
		c.lines.WriteString("br $loop\n")
	case *BlockStmt:
		c.genBlock(st.Block)
	}
}

func (c *Compiler) genElse(e Stmt) {
	switch x := e.(type) {
	case *Block:
		c.genBlock(x)
	case *IfStmt:
		c.genStmt(x)
	}
}

func (c *Compiler) genFor(st *ForStmt) {
	vln := st.Var
	if l, ok := c.loopVarLocal[st]; ok {
		vln = l
	}
	if st.IsArray {
		c.genExpr(st.Iterable)
		c.lines.WriteString("local.set $svl-sc0\n")
		c.lines.WriteString("i32.const 0\nlocal.set $svl-sc1\n")
		c.lines.WriteString("block $done\n  loop $loop\n")
		c.lines.WriteString("local.get $svl-sc1\nlocal.get $svl-sc0\ni32.load\ni32.ge_s br_if $done\n")
		c.lines.WriteString("local.get $svl-sc0\ni32.const 4\ni32.add\nlocal.get $svl-sc1\ni32.const 4\ni32.mul\ni32.add\ni32.load\n")
		fmt.Fprintf(c.lines, "local.set $%s\n", vln)
		c.genBlock(st.Body)
		c.lines.WriteString("local.get $svl-sc1\ni32.const 1\ni32.add\nlocal.set $svl-sc1\nbr $loop\n  end\nend\n")
		return
	}
	c.genExpr(st.Start)
	c.lines.WriteString("local.set $svl-sc0\n")
	c.genExpr(st.End)
	c.lines.WriteString("local.set $svl-sc1\n")
	fmt.Fprintf(c.lines, "local.get $svl-sc0\nlocal.set $%s\n", vln)
	c.lines.WriteString("block $done\n  loop $loop\n")
	fmt.Fprintf(c.lines, "local.get $%s\nlocal.get $svl-sc1\ni32.lt_s i32.eqz br_if $done\n", vln)
	c.genBlock(st.Body)
	fmt.Fprintf(c.lines, "local.get $%s\ni32.const 1\ni32.add\nlocal.set $%s\nbr $loop\n  end\nend\n", vln, vln)
}

func (c *Compiler) genAssign(st *AssignStmt) {
	switch t := st.Target.(type) {
	case *Ident:
		ln := c.identLocal[t]
		if ln == "" {
			ln = t.Name
		}
		k := c.localKind[ln]
		if st.Op == "=" {
			c.genExpr(st.Value)
			fmt.Fprintf(c.lines, "local.set $%s\n", ln)
			return
		}
		fmt.Fprintf(c.lines, "local.get $%s\n", ln)
		c.genExpr(st.Value)
		c.lines.WriteString(compoundOp(st.Op, k))
		fmt.Fprintf(c.lines, "local.set $%s\n", ln)
	case *IndexExpr:
		c.genIndexAssign(st, t)
	case *FieldAccess:
		c.genFieldAssign(st, t)
	}
}

func (c *Compiler) genIndexAssign(st *AssignStmt, t *IndexExpr) {
	if st.Op == "=" {
		// evaluate the value first (into $3) so the RHS cannot clobber the
		// LHS address scratch ($svl-sc0/$svl-sc1/$svl-sc2) that emitIndexAddr computes
		c.genExpr(st.Value)
		c.lines.WriteString("local.set $svl-sc3\n")
		c.emitIndexAddr(t.Source, t.Index, "$svl-sc2")
		c.lines.WriteString("local.get $svl-sc2\nlocal.get $svl-sc3\ni32.store\n")
		return
	}
	c.emitIndexAddr(t.Source, t.Index, "$svl-sc2")
	c.lines.WriteString("local.get $svl-sc2\ni32.load\nlocal.set $svl-sc3\n")
	c.genExpr(st.Value)
	c.lines.WriteString("local.set $svl-sc4\n")
	fmt.Fprintf(c.lines, "local.get $svl-sc3\nlocal.get $svl-sc4\n%s\nlocal.set $svl-sc5\n", compoundOp(st.Op, KindI32))
	c.lines.WriteString("local.get $svl-sc2\nlocal.get $svl-sc5\ni32.store\n")
}

func (c *Compiler) genFieldAssign(st *AssignStmt, t *FieldAccess) {
	off := c.fieldOffsets[t]
	c.genExpr(t.Source)
	c.lines.WriteString("local.set $svl-sc0\n")
	if st.Op == "=" {
		c.genExpr(st.Value)
		c.lines.WriteString("local.set $svl-sc1\n")
		fmt.Fprintf(c.lines, "local.get $svl-sc0\nlocal.get $svl-sc1\ni32.store offset=%d\n", off)
		return
	}
	fmt.Fprintf(c.lines, "local.get $svl-sc0\ni32.load offset=%d\nlocal.set $svl-sc1\n", off)
	c.genExpr(st.Value)
	c.lines.WriteString("local.set $svl-sc2\n")
	c.lines.WriteString("local.get $svl-sc1\nlocal.get $svl-sc2\ni32.add\nlocal.set $svl-sc3\n")
	fmt.Fprintf(c.lines, "local.get $svl-sc0\nlocal.get $svl-sc3\ni32.store offset=%d\n", off)
}

func (c *Compiler) emitIndexAddr(src, idx Expr, addrScratch string) {
	c.genExpr(src)
	c.lines.WriteString("local.set $svl-sc0\n")
	c.genExpr(idx)
	c.lines.WriteString("local.set $svl-sc1\n")
	c.lines.WriteString("local.get $svl-sc1\ni32.const 0\ni32.lt_s\nif unreachable end\n")
	c.lines.WriteString("local.get $svl-sc1\nlocal.get $svl-sc0\ni32.load\ni32.ge_s\nif unreachable end\n")
	fmt.Fprintf(c.lines, "local.get $svl-sc0\ni32.const 4\ni32.add\nlocal.get $svl-sc1\ni32.const 4\ni32.mul\ni32.add\nlocal.set %s\n", addrScratch)
}

func compoundOp(op string, k Kind) string {
	switch op {
	case "+=":
		if k == KindF64 {
			return "f64.add\n"
		}
		return "i32.add\n"
	case "-=":
		if k == KindF64 {
			return "f64.sub\n"
		}
		return "i32.sub\n"
	case "*=":
		if k == KindF64 {
			return "f64.mul\n"
		}
		return "i32.mul\n"
	case "/=":
		if k == KindF64 {
			return "f64.div\n"
		}
		return "i32.div_s\n"
	case "%=":
		return "i32.rem_s\n"
	}
	return "i32.add\n"
}

// genExpr emits an expression leaving its value on the stack.
func (c *Compiler) genExpr(e Expr) {
	if e == nil {
		return
	}
	switch x := e.(type) {
	case *Literal:
		switch x.Kind {
		case "int":
			fmt.Fprintf(c.lines, "i32.const %s\n", x.Val)
		case "float":
			fmt.Fprintf(c.lines, "f64.const %s\n", x.Val)
		case "bool":
			if x.Val == "true" {
				c.lines.WriteString("i32.const 1\n")
			} else {
				c.lines.WriteString("i32.const 0\n")
			}
		case "string":
			fmt.Fprintf(c.lines, "i32.const %d\n", c.stringOffsets[x.Val])
		case "null":
			c.lines.WriteString("i32.const 0\n")
		}
	case *Ident:
		ln := c.identLocal[x]
		if ln == "" {
			ln = x.Name
		}
		// Check if this is a global constant
		isGlobal := false
		for _, g := range c.prog.Globals {
			if g.Name == x.Name && g.Const {
				isGlobal = true
				break
			}
		}
		if isGlobal {
			fmt.Fprintf(c.lines, "global.get $%s\n", ln)
		} else {
			fmt.Fprintf(c.lines, "local.get $%s\n", ln)
		}
	case *Unary:
		operand := c.curNodeKind[x.Operand]
		switch x.Op {
		case "-":
			if operand == KindF64 {
				c.lines.WriteString("f64.const 0\n")
				c.genExpr(x.Operand)
				c.lines.WriteString("f64.sub\n")
			} else {
				c.lines.WriteString("i32.const 0\n")
				c.genExpr(x.Operand)
				c.lines.WriteString("i32.sub\n")
			}
		case "!":
			c.genExpr(x.Operand)
			c.lines.WriteString("i32.eqz\n")
		case "~":
			c.genExpr(x.Operand)
			c.lines.WriteString("i32.const -1\ni32.xor\n")
		case "+":
			c.genExpr(x.Operand)
		}
	case *Binary:
		c.genBinary(x)
	case *IfExpr:
		c.genIfExpr(x)
	case *CallExpr:
		c.genCall(x)
	case *IndexExpr:
		c.emitIndexAddr(x.Source, x.Index, "$svl-sc2")
		c.lines.WriteString("local.get $svl-sc2\ni32.load\n")
	case *FieldAccess:
		c.genExpr(x.Source)
		fmt.Fprintf(c.lines, "i32.load offset=%d\n", c.fieldOffsets[x])
	case *ArrayLit:
		n := len(x.Elements)
		fmt.Fprintf(c.lines, "i32.const %d\ncall $alloc\nlocal.set $svl-sc0\n", 4+n*4)
		fmt.Fprintf(c.lines, "local.get $svl-sc0\ni32.const %d\ni32.store\n", n)
		for i, el := range x.Elements {
			c.genExpr(el)
			c.lines.WriteString("local.set $svl-sc3\n")
			fmt.Fprintf(c.lines, "local.get $svl-sc0\ni32.const %d\ni32.add\nlocal.get $svl-sc3\ni32.store\n", 4+i*4)
		}
		c.lines.WriteString("local.get $svl-sc0\n")
	case *StructLit:
		si := c.structs[x.Name]
		// Use scratch locals based on nesting level to avoid conflicts
		// Each level uses 3 i32 scratch locals: base*3, base*3+1, base*3+2
		base := c.structNesting * 3
		c.structNesting++
		ptrLocal := fmt.Sprintf("$svl-sc%d", base)
		valLocal := fmt.Sprintf("$svl-sc%d", base+1)
		saveLocal := fmt.Sprintf("$svl-sc%d", base+2)

		// Allocate struct and save pointer
		fmt.Fprintf(c.lines, "i32.const %d\ncall $alloc\nlocal.set %s\n", si.Size, ptrLocal)
		for _, f := range x.Fields {
			off := si.Offset[f.Name]
			// Save outer struct pointer
			fmt.Fprintf(c.lines, "local.get %s\nlocal.set %s\n", ptrLocal, saveLocal)
			c.genExpr(f.Value)
			// Restore outer struct pointer
			fmt.Fprintf(c.lines, "local.get %s\nlocal.set %s\n", saveLocal, ptrLocal)
			// Field value is on stack, store it
			fmt.Fprintf(c.lines, "local.set %s\n", valLocal)
			fmt.Fprintf(c.lines, "local.get %s\nlocal.get %s\ni32.store offset=%d\n", ptrLocal, valLocal, off)
		}
		fmt.Fprintf(c.lines, "local.get %s\n", ptrLocal)
		c.structNesting--
	case *MatchExpr:
		c.genMatch(x)
	}
}

func (c *Compiler) genBinary(x *Binary) {
	op := x.Op
	if op == "&&" || op == "||" {
		c.genExpr(x.Left)
		c.lines.WriteString("if (result i32)\n")
		if op == "&&" {
			c.genExpr(x.Right)
			c.lines.WriteString("i32.const 0\ni32.ne\n")
			c.lines.WriteString("else\ni32.const 0\n")
		} else {
			c.lines.WriteString("i32.const 1\nelse\n")
			c.genExpr(x.Right)
			c.lines.WriteString("i32.const 0\ni32.ne\n")
		}
		c.lines.WriteString("end\n")
		return
	}
	lk := c.curNodeKind[x.Left]
	rk := c.curNodeKind[x.Right]
	useF64 := lk == KindF64 || rk == KindF64
	c.genExpr(x.Left)
	c.genExpr(x.Right)
	if useF64 {
		switch op {
		case "+":
			c.lines.WriteString("f64.add\n")
		case "-":
			c.lines.WriteString("f64.sub\n")
		case "*":
			c.lines.WriteString("f64.mul\n")
		case "/":
			c.lines.WriteString("f64.div\n")
		case "==":
			c.lines.WriteString("f64.eq\n")
		case "!=":
			c.lines.WriteString("f64.ne\n")
		case "<":
			c.lines.WriteString("f64.lt\n")
		case ">":
			c.lines.WriteString("f64.gt\n")
		case "<=":
			c.lines.WriteString("f64.le\n")
		case ">=":
			c.lines.WriteString("f64.ge\n")
		}
		return
	}
	switch op {
	case "+":
		c.lines.WriteString("i32.add\n")
	case "-":
		c.lines.WriteString("i32.sub\n")
	case "*":
		c.lines.WriteString("i32.mul\n")
	case "/":
		c.lines.WriteString("i32.div_s\n")
	case "%":
		c.lines.WriteString("i32.rem_s\n")
	case "==":
		c.lines.WriteString("i32.eq\n")
	case "!=":
		c.lines.WriteString("i32.ne\n")
	case "<":
		c.lines.WriteString("i32.lt_s\n")
	case ">":
		c.lines.WriteString("i32.gt_s\n")
	case "<=":
		c.lines.WriteString("i32.le_s\n")
	case ">=":
		c.lines.WriteString("i32.ge_s\n")
	case "&":
		c.lines.WriteString("i32.and\n")
	case "|":
		c.lines.WriteString("i32.or\n")
	case "^":
		c.lines.WriteString("i32.xor\n")
	case "<<":
		c.lines.WriteString("i32.shl\n")
	case ">>":
		c.lines.WriteString("i32.shr_s\n")
	}
}

func (c *Compiler) genIfExpr(x *IfExpr) {
	vt := "i32"
	if c.curNodeKind[x.Then] == KindF64 || c.curNodeKind[x.Else] == KindF64 {
		vt = "f64"
	}
	// block $out (result T)
	//   block $then
	//     <cond> i32.eqz br_if $then
	//     <then> br $out
	//   end
	//   <else>
	// end
	c.lines.WriteString("block $out (result " + vt + ")\n")
	c.lines.WriteString("block $then\n")
	c.genExpr(x.Cond)
	c.lines.WriteString("i32.eqz\nbr_if $then\n")
	c.genExpr(x.Then)
	c.lines.WriteString("br $out\n")
	c.lines.WriteString("end\n")
	c.genExpr(x.Else)
	c.lines.WriteString("end\n")
}

func (c *Compiler) genCall(x *CallExpr) {
	switch x.Callee {
	case "len":
		c.genExpr(x.Args[0])
		c.lines.WriteString("i32.load\n")
	case "zeros":
		c.genExpr(x.Args[0])
		c.lines.WriteString("local.set $svl-sc0\n")
		c.lines.WriteString("i32.const 4\nlocal.get $svl-sc0\ni32.const 4\ni32.mul\ni32.add\ncall $alloc\nlocal.set $svl-sc1\n")
		c.lines.WriteString("local.get $svl-sc1\nlocal.get $svl-sc0\ni32.store\n")
		c.lines.WriteString("local.get $svl-sc1\ni32.const 4\ni32.add\ni32.const 0\nlocal.get $svl-sc0\ni32.const 4\ni32.mul\nmemory.fill\n")
		c.lines.WriteString("local.get $svl-sc1\n")
	case "free":
		c.genExpr(x.Args[0])
		c.lines.WriteString("call $free\n")
	case "print":
		arg := x.Args[0]
		k := c.curNodeKind[arg]
		if k == KindStr || k == KindF64 && false {
			c.genExpr(arg)
			c.lines.WriteString("local.set $svl-sc0\n")
			c.lines.WriteString("local.get $svl-sc0\ni32.const 4\ni32.add\nlocal.get $svl-sc0\ni32.load\ncall $print\n")
		} else {
			c.genExpr(arg)
			c.lines.WriteString("call $print_int\n")
		}
	case "print_int":
		c.genExpr(x.Args[0])
		c.lines.WriteString("call $print_int\n")
	case "putc":
		c.genExpr(x.Args[0])
		c.lines.WriteString("call $putc\n")
	case "read_key":
		c.lines.WriteString("call $read_key\n")
	case "clear":
		c.lines.WriteString("call $clear\n")
	case "malloc", "iterator_next", "await":
		for _, a := range x.Args {
			c.genExpr(a)
		}
		fmt.Fprintf(c.lines, "call $%s\n", x.Callee)
	case "str_at", "str_len":
		for _, a := range x.Args {
			c.genExpr(a)
		}
		fmt.Fprintf(c.lines, "call $%s\n", x.Callee)
	case "str_concat":
		// a = sc0, b = sc1, r = sc2, tot = sc3
		c.genExpr(x.Args[0])
		c.genExpr(x.Args[1])
		c.lines.WriteString("local.set $svl-sc1\nlocal.set $svl-sc0\n")
		c.lines.WriteString("local.get $svl-sc0\ni32.load\nlocal.get $svl-sc1\ni32.load\ni32.add\nlocal.set $svl-sc3\n")
		c.lines.WriteString("local.get $svl-sc3\ni32.const 4\ni32.add\ncall $alloc\nlocal.set $svl-sc2\n")
		c.lines.WriteString("local.get $svl-sc2\nlocal.get $svl-sc3\ni32.store\n")
		c.lines.WriteString("local.get $svl-sc2\ni32.const 4\ni32.add\nlocal.get $svl-sc0\ni32.const 4\ni32.add\nlocal.get $svl-sc0\ni32.load\nmemory.copy\n")
		c.lines.WriteString("local.get $svl-sc2\ni32.const 4\ni32.add\nlocal.get $svl-sc0\ni32.load\ni32.add\nlocal.get $svl-sc1\ni32.const 4\ni32.add\nlocal.get $svl-sc1\ni32.load\nmemory.copy\n")
		c.lines.WriteString("local.get $svl-sc2\n")
	case "str_int":
		// sc0=n, sc1=sign, sc2=abs, sc3=count, sc4=ptr, sc5=writeptr/working
		c.genExpr(x.Args[0])
		c.lines.WriteString("local.set $svl-sc0\n")
		c.lines.WriteString("local.get $svl-sc0\ni32.const 0\ni32.lt_s\nif\n")
		c.lines.WriteString("i32.const 1\nlocal.set $svl-sc1\nlocal.get $svl-sc0\ni32.const 0\ni32.sub\nlocal.set $svl-sc2\n")
		c.lines.WriteString("else\n")
		c.lines.WriteString("i32.const 0\nlocal.set $svl-sc1\nlocal.get $svl-sc0\nlocal.set $svl-sc2\n")
		c.lines.WriteString("end\n")
		c.lines.WriteString("i32.const 0\nlocal.set $svl-sc3\nlocal.get $svl-sc2\nlocal.set $svl-sc5\n")
		c.lines.WriteString("block $sdone\nloop $sloop\n")
		c.lines.WriteString("local.get $svl-sc5\ni32.const 0\ni32.le_s\nbr_if $sdone\n")
		c.lines.WriteString("local.get $svl-sc5\ni32.const 10\ni32.div_u\nlocal.set $svl-sc5\n")
		c.lines.WriteString("local.get $svl-sc3\ni32.const 1\ni32.add\nlocal.set $svl-sc3\n")
		c.lines.WriteString("br $sloop\nend\nend\n")
		c.lines.WriteString("local.get $svl-sc3\ni32.const 0\ni32.eq\nif\ni32.const 1\nlocal.set $svl-sc3\nend\n")
		c.lines.WriteString("local.get $svl-sc3\nlocal.get $svl-sc1\ni32.add\ni32.const 4\ni32.add\ncall $alloc\nlocal.set $svl-sc4\n")
		c.lines.WriteString("local.get $svl-sc4\nlocal.get $svl-sc3\nlocal.get $svl-sc1\ni32.add\ni32.store\n")
		c.lines.WriteString("local.get $svl-sc4\ni32.const 4\ni32.add\nlocal.get $svl-sc1\ni32.add\nlocal.get $svl-sc3\ni32.const 1\ni32.sub\ni32.add\nlocal.set $svl-sc5\n")
		c.lines.WriteString("local.get $svl-sc2\ni32.const 0\ni32.eq\nif\n")
		c.lines.WriteString("local.get $svl-sc5\ni32.const 48\ni32.store8\n")
		c.lines.WriteString("else\nblock $wdone\nloop $wloop\n")
		c.lines.WriteString("local.get $svl-sc2\ni32.const 0\ni32.le_s\nbr_if $wdone\n")
		c.lines.WriteString("local.get $svl-sc5\nlocal.get $svl-sc2\ni32.const 10\ni32.rem_u\ni32.const 48\ni32.add\ni32.store8\n")
		c.lines.WriteString("local.get $svl-sc5\ni32.const 1\ni32.sub\nlocal.set $svl-sc5\n")
		c.lines.WriteString("local.get $svl-sc2\ni32.const 10\ni32.div_u\nlocal.set $svl-sc2\n")
		c.lines.WriteString("br $wloop\nend\nend\nend\n")
		c.lines.WriteString("local.get $svl-sc1\nif\n")
		c.lines.WriteString("local.get $svl-sc4\ni32.const 4\ni32.add\ni32.const 45\ni32.store8\n")
		c.lines.WriteString("end\n")
		c.lines.WriteString("local.get $svl-sc4\n")
	default:
		for _, a := range x.Args {
			c.genExpr(a)
		}
		fmt.Fprintf(c.lines, "call $f%s\n", x.Callee)
	}
}

func (c *Compiler) genMatch(x *MatchExpr) {
	vt := "i32"
	if len(x.Arms) > 0 && c.curNodeKind[x.Arms[len(x.Arms)-1].Body] == KindF64 {
		vt = "f64"
	}
	c.genExpr(x.Subject)
	c.lines.WriteString("local.set $svl-sc0\n")
	c.lines.WriteString("block $out (result " + vt + ")\n")
	for i, ar := range x.Arms {
		if ar.Pattern == "_" {
			// wildcard: fallback, must be last
			c.genExpr(ar.Body)
			c.lines.WriteString("br $out\n")
			break
		}
		fmt.Fprintf(c.lines, "block $s%d\n", i)
		c.lines.WriteString("local.get $svl-sc0\n")
		fmt.Fprintf(c.lines, "i32.const %s\ni32.eq\ni32.eqz\nbr_if $s%d\n", ar.Pattern, i)
		c.genExpr(ar.Body)
		c.lines.WriteString("br $out\n")
		c.lines.WriteString("end\n")
	}
	c.lines.WriteString("end\n")
}

// ------------------------- host/heap scanning -------------------------

func collectHosts(b *Block, into map[string]bool) {
	if b == nil {
		return
	}
	for _, s := range b.Stmts {
		switch st := s.(type) {
		case *LetStmt:
			collectExprHosts(st.Value, into)
		case *AssignStmt:
			collectExprHosts(st.Value, into)
			collectExprHosts(st.Target, into)
		case *ExprStmt:
			collectExprHosts(st.Expr, into)
		case *IfStmt:
			collectExprHosts(st.Cond, into)
			collectHosts(st.Then, into)
			if st.Else != nil {
				switch e := st.Else.(type) {
				case *Block:
					collectHosts(e, into)
				case *IfStmt:
					collectHostsStmt(e, into)
				}
			}
		case *WhileStmt:
			collectExprHosts(st.Cond, into)
			collectHosts(st.Body, into)
		case *ForStmt:
			if st.Start != nil {
				collectExprHosts(st.Start, into)
			}
			if st.End != nil {
				collectExprHosts(st.End, into)
			}
			if st.Iterable != nil {
				collectExprHosts(st.Iterable, into)
			}
			collectHosts(st.Body, into)
		case *ReturnStmt:
			if st.Value != nil {
				collectExprHosts(st.Value, into)
			}
		case *AssertStmt:
			collectExprHosts(st.Cond, into)
		case *BlockStmt:
			collectHosts(st.Block, into)
		}
	}
}

func collectHostsStmt(s Stmt, into map[string]bool) {
	switch st := s.(type) {
	case *IfStmt:
		collectExprHosts(st.Cond, into)
		collectHosts(st.Then, into)
		if st.Else != nil {
			switch e := st.Else.(type) {
			case *Block:
				collectHosts(e, into)
			case *IfStmt:
				collectHostsStmt(e, into)
			}
		}
	case *WhileStmt:
		collectExprHosts(st.Cond, into)
		collectHosts(st.Body, into)
	case *ForStmt:
		if st.Start != nil {
			collectExprHosts(st.Start, into)
		}
		if st.End != nil {
			collectExprHosts(st.End, into)
		}
		if st.Iterable != nil {
			collectExprHosts(st.Iterable, into)
		}
		collectHosts(st.Body, into)
	case *BlockStmt:
		collectHosts(st.Block, into)
	}
}

func collectExprHosts(e Expr, into map[string]bool) {
	if e == nil {
		return
	}
	switch x := e.(type) {
	case *CallExpr:
		if isHost(x.Callee) {
			into[x.Callee] = true
		}
		for _, a := range x.Args {
			collectExprHosts(a, into)
		}
	case *Binary:
		collectExprHosts(x.Left, into)
		collectExprHosts(x.Right, into)
	case *Unary:
		collectExprHosts(x.Operand, into)
	case *IfExpr:
		collectExprHosts(x.Cond, into)
		collectExprHosts(x.Then, into)
		collectExprHosts(x.Else, into)
	case *IndexExpr:
		collectExprHosts(x.Source, into)
		collectExprHosts(x.Index, into)
	case *FieldAccess:
		collectExprHosts(x.Source, into)
	case *ArrayLit:
		for _, el := range x.Elements {
			collectExprHosts(el, into)
		}
	case *StructLit:
		for _, f := range x.Fields {
			collectExprHosts(f.Value, into)
		}
	case *MatchExpr:
		collectExprHosts(x.Subject, into)
		for _, ar := range x.Arms {
			collectExprHosts(ar.Body, into)
		}
	}
}

func isHost(name string) bool {
	switch name {
	case "print", "print_int", "putc", "read_key", "clear", "malloc", "iterator_next", "await", "str_at", "str_len":
		return true
	}
	return false
}

func bodyUsesHeap(b *Block) bool {
	if b == nil {
		return false
	}
	found := false
	var walk func(e Expr)
	walk = func(e Expr) {
		if e == nil || found {
			return
		}
		switch x := e.(type) {
		case *CallExpr:
			if x.Callee == "zeros" || x.Callee == "free" || x.Callee == "str_concat" || x.Callee == "str_int" {
				found = true
			}
			for _, a := range x.Args {
				walk(a)
			}
		case *ArrayLit:
			found = true
			for _, el := range x.Elements {
				walk(el)
			}
		case *StructLit:
			found = true
			for _, f := range x.Fields {
				walk(f.Value)
			}
		case *Binary:
			walk(x.Left)
			walk(x.Right)
		case *Unary:
			walk(x.Operand)
		case *IfExpr:
			walk(x.Cond)
			walk(x.Then)
			walk(x.Else)
		case *IndexExpr:
			walk(x.Source)
			walk(x.Index)
		case *FieldAccess:
			walk(x.Source)
		case *MatchExpr:
			walk(x.Subject)
			for _, ar := range x.Arms {
				walk(ar.Body)
			}
		}
	}
	var walkBlock func(b *Block)
	var walkBlockStmt func(s Stmt)
	walkBlock = func(b *Block) {
		if found || b == nil {
			return
		}
		for _, s := range b.Stmts {
			switch st := s.(type) {
			case *LetStmt:
				walk(st.Value)
			case *AssignStmt:
				walk(st.Value)
				walk(st.Target)
			case *ExprStmt:
				walk(st.Expr)
			case *IfStmt:
				walk(st.Cond)
				walkBlock(st.Then)
				if st.Else != nil {
					switch e := st.Else.(type) {
					case *Block:
						walkBlock(e)
					case *IfStmt:
						walkBlockStmt(e)
					}
				}
			case *WhileStmt:
				walk(st.Cond)
				walkBlock(st.Body)
			case *ForStmt:
				if st.Start != nil {
					walk(st.Start)
				}
				if st.End != nil {
					walk(st.End)
				}
				if st.Iterable != nil {
					walk(st.Iterable)
				}
				walkBlock(st.Body)
			case *ReturnStmt:
				if st.Value != nil {
					walk(st.Value)
				}
			case *AssertStmt:
				walk(st.Cond)
			case *BlockStmt:
				walkBlock(st.Block)
			}
		}
	}
	walkBlockStmt = func(s Stmt) {
		switch st := s.(type) {
		case *IfStmt:
			walk(st.Cond)
			walkBlock(st.Then)
			if st.Else != nil {
				switch e := st.Else.(type) {
				case *Block:
					walkBlock(e)
				case *IfStmt:
					walkBlockStmt(e)
				}
			}
		case *WhileStmt:
			walk(st.Cond)
			walkBlock(st.Body)
		case *ForStmt:
			if st.Start != nil {
				walk(st.Start)
			}
			if st.End != nil {
				walk(st.End)
			}
			if st.Iterable != nil {
				walk(st.Iterable)
			}
			walkBlock(st.Body)
		case *BlockStmt:
			walkBlock(st.Block)
		}
	}
	walkBlock(b)
	return found
}

func constExpr(e Expr) string {
	if l, ok := e.(*Literal); ok {
		switch l.Kind {
		case "int":
			return "i32.const " + l.Val
		case "float":
			return "f64.const " + l.Val
		case "bool":
			if l.Val == "true" {
				return "i32.const 1"
			}
			return "i32.const 0"
		}
	}
	return "i32.const 0"
}
