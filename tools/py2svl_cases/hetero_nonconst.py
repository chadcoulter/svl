# non-constant index on an int list forces the base to mixed, not wrong-typed
a = [1, 2]
i = 0
a[i] = 3
print(a[0], a[1])
