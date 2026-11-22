"""
LOXER Full-Duplex WebRTC Avatar & Audio Stream Engine
Powered by aiortc, PyAV, and Neural EdgeTTS
"""
import sys
import os
import json
import asyncio
from aiortc import RTCPeerConnection, RTCSessionDescription

async def process_sdp_offer(sdp_str):
    pc = RTCPeerConnection()
    try:
        offer = RTCSessionDescription(sdp=sdp_str, type="offer")
        await pc.setRemoteDescription(offer)
        answer = await pc.createAnswer()
        await pc.setLocalDescription(answer)
        
        result = {
            "success": True,
            "sdp": pc.localDescription.sdp,
            "sdp_type": pc.localDescription.type
        }
        return result
    except Exception as e:
        return {"error": str(e), "success": False}
    finally:
        try:
            await pc.close()
        except Exception:
            pass

def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "No SDP offer provided", "success": False}))
        return
    
    input_file_or_sdp = sys.argv[1]
    sdp_str = ""
    if os.path.exists(input_file_or_sdp):
        with open(input_file_or_sdp, "r", encoding="utf-8") as f:
            sdp_str = f.read()
    else:
        sdp_str = input_file_or_sdp
        
    try:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        res = loop.run_until_complete(process_sdp_offer(sdp_str))
        print(json.dumps(res))
    except Exception as e:
        print(json.dumps({"error": str(e), "success": False}))

if __name__ == '__main__':
    main()
