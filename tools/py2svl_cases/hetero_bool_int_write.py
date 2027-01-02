# bool list, one element overwritten with an int
b = [True, False, False]
b[1] = 7
print(b[0], b[1], b[2])
