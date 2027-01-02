# element map must survive a branch where only one side writes
a = [True, False, False]
cond = True
if cond:
    a[0] = False
else:
    a[1] = True
print(a[0], a[1], a[2])
