def classify(n: int) -> int:
    if n < 0:
        return -1
    elif n == 0:
        return 0
    else:
        return 1

print(classify(-5))
print(classify(0))
print(classify(7))
print(classify(-1))
print(classify(1))
