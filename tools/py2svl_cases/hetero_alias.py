# alias then subscript assignment: both names share the same list object
b = [True, False, False]
c = b
c[0] = 5
print(b[0], b[1], c[0])
