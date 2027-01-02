# Conditions and ranges folded from tracked constants: provably dead branches
# and empty ranges emit no code, so the SVL compiler never sees unreachable
# out-of-bounds or divide-by-zero operations that Python would not execute.
t = 0
xs = [1, 2, 3]
if t:
    print(xs[99])
else:
    print(xs[0])

n = -2
for i in range(n):
    print(xs[99])
print("done")

if (2 + 3) > 4:
    print("yes")
else:
    print(xs[99])

k = 10
k = k - 10
if k:
    print(xs[99])
else:
    print("zero")