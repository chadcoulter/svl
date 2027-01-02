# Constants must survive a branch when the branch does not assign them (so an
# empty range after the branch is still folded), and the else branch must see
# the pre-if value rather than anything the then branch established.
xs = [1, 2, 3]

n = -2
if 1 > 0:
    xs[0] = 9
for i in range(n):
    print(xs[99])
print("done")

# The else branch sees n == 3 (pre-if), not 100 (then branch).
n = 3
if n > 0:
    n = 100
else:
    for i in range(n):
        print("bad")
print("done")

# After the merge n is ambiguous, so it is no longer constant: the loop runs 0
# times here and must not be folded from either branch's value.
n = 3
if n > 0:
    n = 100
else:
    n = -2
for i in range(n):
    print("bad")
print("done")