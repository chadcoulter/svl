# element-level bool kind must win over the int list kind
a = [1, 2, 3]
a[0] = True
print(a[0])
if a[0]:
    print("yes")
