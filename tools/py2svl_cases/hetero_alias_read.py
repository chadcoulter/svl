# reading through an alias before any write
b = [True, False]
c = b
print(c[0], b[1], c[1])
