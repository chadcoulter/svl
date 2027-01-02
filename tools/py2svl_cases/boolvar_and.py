def classify(n: int) -> int:
    ok = n > 0
    small = n < 5
    if ok and small:
        return 1
    return 0
print(classify(3))
print(classify(20))
print(classify(-3))
