import sys
import os

def transcribe(audio_path):
    if not os.path.exists(audio_path):
        print("", file=sys.stderr)
        return

    try:
        from faster_whisper import WhisperModel
        model = WhisperModel("tiny", device="cpu", compute_type="int8")
        segments, info = model.transcribe(audio_path, language="id", beam_size=1)
        text = " ".join([s.text for s in segments]).strip()
        print(text)
    except Exception as e:
        print(f"ERROR: {e}", file=sys.stderr)

if __name__ == '__main__':
    if len(sys.argv) > 1:
        transcribe(sys.argv[1])
    else:
        print("", file=sys.stderr)
