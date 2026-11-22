import edge_tts.constants

print("edge_tts.constants:")
for a in dir(edge_tts.constants):
    if not a.startswith("_"):
        val = getattr(edge_tts.constants, a)
        print(f"{a}: {val}")
