# loop that mixes bool and int element writes
a = [True, True]
for i in range(3):
    a[i % 2] = i
print(a[0], a[1])
