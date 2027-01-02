# int element must stay int in arithmetic
a = [True, False]
a[1] = 4
print(a[1] + 10)
print(a[0])
