# A branch guarded by a constant condition is dead: Python never runs it, so
# py2svl must not emit it (the SVL compiler would reject unreachable code that
# is statically out-of-bounds or divides by zero).
xs = [1, 2, 3]
if 0:
    print(xs[99])
    print(1 // 0)
else:
    print(xs[0])

if 1:
    print(xs[2])
else:
    print(xs[99])

i = 5
if 0:
    i = xs[0]
print(i)