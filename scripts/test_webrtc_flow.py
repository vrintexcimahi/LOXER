import asyncio
from aiortc import RTCPeerConnection, RTCSessionDescription
import subprocess
import json

async def test():
    # 1. Create client PC and offer
    client_pc = RTCPeerConnection()
    # add transceiver
    client_pc.addTransceiver("video", direction="recvonly")
    client_pc.addTransceiver("audio", direction="recvonly")
    offer = await client_pc.createOffer()
    await client_pc.setLocalDescription(offer)
    
    print("Client Offer Generated. Length:", len(offer.sdp))
    
    # 2. Test engine
    proc = subprocess.run(
        ["/home/vrintex/.hermes/hermes-agent/venv/bin/python3", "/home/vrintex/loxer/scripts/webrtc_avatar_engine.py", offer.sdp],
        capture_output=True,
        text=True
    )
    print("Engine Output:", proc.stdout)
    if proc.stderr:
        print("Engine Stderr:", proc.stderr)
        
    res = json.loads(proc.stdout)
    if res.get("success"):
        answer = RTCSessionDescription(sdp=res["sdp"], type=res["sdp_type"])
        await client_pc.setRemoteDescription(answer)
        print("Client successfully set remote description with Server Answer!")
        print("Signaling state:", client_pc.signalingState)
        
    await client_pc.close()

if __name__ == '__main__':
    asyncio.run(test())
