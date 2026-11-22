import os
import subprocess
import sys

def main():
    base_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'public', 'interview'))
    if not os.path.exists(base_dir):
        os.makedirs(base_dir, exist_ok=True)

    female_img = os.path.join(base_dir, 'recruiter_female_zoom.jpg')
    male_img = os.path.join(base_dir, 'recruiter_male_zoom.jpg')

    targets = [
        (female_img, 'female_idle.mp4', 'female_speaking.mp4'),
        (male_img, 'male_idle.mp4', 'male_speaking.mp4'),
    ]

    for img_path, idle_name, speak_name in targets:
        if not os.path.exists(img_path):
            print(f"Image not found: {img_path}")
            continue

        idle_out = os.path.join(base_dir, idle_name)
        speak_out = os.path.join(base_dir, speak_name)

        # 1. Generate Idle Video (Gentle breathing/sway)
        vf_idle = (
            "zoompan=z='if(lte(mod(on,75),38),1+0.025*(mod(on,38)/38),1+0.025*(1-(mod(on,38)/38)))'"
            ":d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1280x720:fps=25,format=yuv420p"
        )
        cmd_idle = [
            'ffmpeg', '-y', '-loop', '1', '-i', img_path,
            '-t', '6',
            '-vf', vf_idle,
            '-c:v', 'libx264', '-preset', 'medium', '-crf', '22',
            '-movflags', '+faststart',
            idle_out
        ]
        print(f"Generating {idle_name}...")
        subprocess.run(cmd_idle, check=True)
        print(f"Done: {idle_out} ({os.path.getsize(idle_out)} bytes)")

        # 2. Generate Speaking Video (Subtle posture shift & conversational movement)
        vf_speak = (
            "zoompan=z='if(lte(mod(on,50),25),1+0.04*(mod(on,25)/25),1+0.04*(1-(mod(on,25)/25)))'"
            ":d=1:x='iw/2-(iw/zoom/2)+1.5*sin(on*0.1)':y='ih/2-(ih/zoom/2)+1.0*cos(on*0.08)':s=1280x720:fps=25,format=yuv420p"
        )
        cmd_speak = [
            'ffmpeg', '-y', '-loop', '1', '-i', img_path,
            '-t', '6',
            '-vf', vf_speak,
            '-c:v', 'libx264', '-preset', 'medium', '-crf', '22',
            '-movflags', '+faststart',
            speak_out
        ]
        print(f"Generating {speak_name}...")
        subprocess.run(cmd_speak, check=True)
        print(f"Done: {speak_out} ({os.path.getsize(speak_out)} bytes)")

if __name__ == '__main__':
    main()
