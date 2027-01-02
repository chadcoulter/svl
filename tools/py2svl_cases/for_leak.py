# The loop variable must keep its last value after the loop, and writes to it
# inside the body must survive (Python semantics).
i = 0
for i in range(3):
    pass
print(i)

j = 100
for j in range(3):
    j = j + 10
print(j)

# Nested loops reusing the same variable.
for i in range(3):
    for i in range(2):
        pass
print(i)

# An empty range binds nothing, so the variable keeps its previous value.
i = 7
for i in range(0):
    pass
print(i)

print("done")