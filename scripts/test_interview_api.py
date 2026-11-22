import requests
import json

def test_apis():
    base = "http://127.0.0.1:3035"
    
    # 1. Test TTS Endpoint
    print("\n--- 1. Testing Voice TTS ---")
    tts_res = requests.post(
        f"{base}/api/local/interview/voice/tts",
        json={"text": "Halo, selamat datang di sesi wawancara LOXER.", "persona": "female"},
        headers={"Content-Type": "application/json"}
    )
    print("Status:", tts_res.status_code)
    print("Response:", tts_res.json())

    # 2. Test RTC Offer Endpoint
    print("\n--- 2. Testing RTC Offer ---")
    offer_res = requests.post(
        f"{base}/api/interview/rtc/offer",
        json={"session_id": "test-sess-123", "sdp": "v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=sendrecv\r\n"},
        headers={"Content-Type": "application/json"}
    )
    print("Status:", offer_res.status_code)
    print("Response:", offer_res.json())

    # 3. Test Interrupt Endpoint
    print("\n--- 3. Testing Interview Interrupt ---")
    int_res = requests.post(
        f"{base}/api/interview/interrupt",
        json={"session_id": "test-sess-123"},
        headers={"Content-Type": "application/json"}
    )
    print("Status:", int_res.status_code)
    print("Response:", int_res.json())

if __name__ == '__main__':
    test_apis()
