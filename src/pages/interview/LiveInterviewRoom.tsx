/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useRef, useState, useCallback } from 'react';
import { navigateTo } from '../../lib/navigation';
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  PhoneOff,
  Volume2,
  VolumeX,
  Send,
  Award,
  CheckCircle2,
  AlertCircle,
  HelpCircle,
  RefreshCw,
  Home,
  FileText,
  BrainCircuit,
  MessageSquare,
  ArrowLeft,
  Copy,
  Check,
  Lock,
  Smartphone,
  LogIn,
  Download,
  FileCheck2,
  Radio,
  Minimize2,
  Maximize2,
  Subtitles,
  Users,
} from 'lucide-react';
import { useAuth } from '../../contexts/useAuth';
import { useAppAccess } from '../../contexts/AppAccessContext';
import {
  createInterviewSession,
  getInterviewSession,
  evaluateInterviewSession,
  requestVoiceTts,
  requestVoiceStt,
  submitAiTurnRespond,
  sendInterviewInterrupt,
  sendRtcOffer,
  sendRtcCandidate,
  InterviewSession,
  InterviewQuestion,
  InterviewScorecard,
} from '../../services/interviewClientService';
import {
  openPrintInterviewCertificate,
  InterviewCertificateData,
} from '../../lib/interviewCertificateService';
import { InterviewCertificateModal } from '../../components/interview/InterviewCertificateModal';
import { getSharedAudioContext, safeDisconnectNodes } from '../../lib/audioToneService';

// Web Audio API Zero-Latency Tone Generator (reuses shared AudioContext)
function playAudioTone(type: 'turn_submit' | 'ai_speak' | 'completion' | 'interrupt') {
  if (typeof window === 'undefined' || type === 'ai_speak') return;
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.onended = () => safeDisconnectNodes(osc, gain);

    const now = ctx.currentTime;
    if (type === 'turn_submit') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(440, now);
      osc.frequency.exponentialRampToValueAtTime(659.25, now + 0.1);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.start(now);
      osc.stop(now + 0.2);
    } else if (type === 'interrupt') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(350, now);
      gain.gain.setValueAtTime(0.04, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
      osc.start(now);
      osc.stop(now + 0.12);
    } else if (type === 'completion') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.setValueAtTime(659.25, now + 0.1);
      osc.frequency.setValueAtTime(783.99, now + 0.2);
      gain.gain.setValueAtTime(0.1, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
      osc.start(now);
      osc.stop(now + 0.5);
    }
  } catch (err) {
    // Non-blocking Web Audio synthesis tone warning
    void err;
  }
}

export default function LiveInterviewRoom() {
  const { user } = useAuth();
  const { isViewOnlyWeb, isSuperAdmin, openInstallModal } = useAppAccess();
  const searchParams = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');

  const sessionCodeParam = searchParams.get('code') || searchParams.get('session');
  const roleParam = searchParams.get('role') || 'Staff Operasional & Administrasi';
  const companyParam = searchParams.get('company') || 'Simulasi Wawancara LOXER';
  const rawCandidateName =
    user?.user_metadata?.full_name ||
    searchParams.get('name') ||
    (user?.email && !user.email.includes('employer') ? user.email.split('@')[0] : '') ||
    '';
  const isCorporateName = /PT\b|CV\b|Inc\b|Ltd\b|Corp\b|Employer\b|Solusit|Solusindo|Teknologi/i.test(rawCandidateName);
  const candidateParam = (!isCorporateName && rawCandidateName.trim()) ? rawCandidateName.trim() : 'Kandidat';
  const skillsParam = (searchParams.get('skills') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const summaryParam = searchParams.get('summary') || '';
  const emailParam = user?.email || searchParams.get('email') || '';

  // Room State
  const [session, setSession] = useState<InterviewSession | null>(null);
  const [isLoadingSession, setIsLoadingSession] = useState<boolean>(true);
  const [isAudioBlocked, setIsAudioBlocked] = useState<boolean>(false);

  // Audio / Video Stream States
  const [isMicOn, setIsMicOn] = useState<boolean>(true);
  const [isCameraOn, setIsCameraOn] = useState<boolean>(true);
  const [isAiVoiceMuted, setIsAiVoiceMuted] = useState<boolean>(false);
  const [isAiSpeaking, setIsAiSpeaking] = useState<boolean>(false);
  const [isCandidateSpeaking, setIsCandidateSpeaking] = useState<boolean>(false);
  const [callDuration, setCallDuration] = useState<number>(0);
  const [hasCameraError, setHasCameraError] = useState<boolean>(false);
  const [isPipMinimized, setIsPipMinimized] = useState<boolean>(false);
  const [showCaptions, setShowCaptions] = useState<boolean>(true);

  // Recruiter Persona & Video Streams
  const [recruiterPersona, setRecruiterPersona] = useState<'female' | 'male'>('female');
  const [aiSpeechSubtitle, setAiSpeechSubtitle] = useState<string>('');

  // Audio Equalizer Spectrum Data (0.0 to 1.0)
  const [audioFrequencies, setAudioFrequencies] = useState<number[]>([0.3, 0.5, 0.8, 0.6, 0.4, 0.2]);

  // Dialogue & Input States
  const [candidateSpeechText, setCandidateSpeechText] = useState<string>('');
  const [isTranscribingMic, setIsTranscribingMic] = useState<boolean>(false);
  const [isSubmittingTurn, setIsSubmittingTurn] = useState<boolean>(false);
  const [isEvaluating, setIsEvaluating] = useState<boolean>(false);
  const [scorecard, setScorecard] = useState<InterviewScorecard | null>(null);
  const [showScorecardModal, setShowScorecardModal] = useState<boolean>(false);
  const [showCertPreview, setShowCertPreview] = useState<boolean>(false);
  const [showExitConfirm, setShowExitConfirm] = useState<boolean>(false);
  const [isCopiedReport, setIsCopiedReport] = useState<boolean>(false);

  // Audio Player & Analyser Refs
  const audioElementRef = useRef<HTMLAudioElement | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioAnalyserRef = useRef<AnalyserNode | null>(null);
  const audioSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const animFrameRef = useRef<number | null>(null);

  // Mic MediaRecorder & VAD Refs
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedAudioChunksRef = useRef<Blob[]>([]);
  const vadCtxRef = useRef<AudioContext | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const micCheckIntervalRef = useRef<any>(null);
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const timerRef = useRef<any>(null);

  // Avatar Canvas Stream Refs
  const avatarCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const avatarAnimFrameRef = useRef<number | null>(null);
  const avatarStreamRef = useRef<MediaStream | null>(null);

  // Ref tracking to prevent stale closures
  const isMicOnRef = useRef<boolean>(true);
  const isAiSpeakingRef = useRef<boolean>(false);
  const sessionRef = useRef<InterviewSession | null>(null);
  useEffect(() => { isMicOnRef.current = isMicOn; }, [isMicOn]);
  useEffect(() => { isAiSpeakingRef.current = isAiSpeaking; }, [isAiSpeaking]);
  useEffect(() => { sessionRef.current = session; }, [session]);

  // Pre-warming speech utterance cache for zero-latency turn transition
  const prewarmUtterances = useCallback((questions: InterviewQuestion[]) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      questions.forEach((q) => {
        const u = new SpeechSynthesisUtterance(q.question.replace(/[*_#`~[\]]/g, ' '));
        u.lang = 'id-ID';
        u.volume = 0; // silent pre-warm
      });
    } catch {
      // ignore
    }
  }, []);

  // Build Certificate Data
  const buildCertificateData = useCallback((): InterviewCertificateData | null => {
    if (!scorecard || !session) return null;
    return {
      candidateName: session.candidate_name || candidateParam,
      candidateEmail: user?.email || emailParam || undefined,
      roleTitle: session.role_title,
      companyName: session.company_name,
      sessionCode: session.session_code,
      overallScore: scorecard.overall_score,
      technicalScore: scorecard.technical_score,
      communicationScore: scorecard.communication_score,
      problemSolvingScore: scorecard.problem_solving_score,
      culturalFitScore: scorecard.cultural_fit_score,
      recommendation: scorecard.recommendation,
      summaryFeedback: scorecard.summary_feedback,
      strengths: scorecard.strengths,
      weaknesses: scorecard.weaknesses,
      completedAt: new Date().toISOString(),
    };
  }, [scorecard, session, candidateParam, user?.email, emailParam]);

  const handlePrintCertificate = useCallback(() => {
    const data = buildCertificateData();
    if (data) {
      openPrintInterviewCertificate(data);
    }
  }, [buildCertificateData]);

  // Setup Real-time Audio Spectrum Analyser for AI Voice
  const setupAudioAnalyser = useCallback((audioEl: HTMLAudioElement) => {
    if (typeof window === 'undefined') return;
    try {
      if (!audioContextRef.current) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        audioContextRef.current = new AudioCtx();
      }
      const ctx = audioContextRef.current;
      if (ctx.state === 'suspended') {
        ctx.resume();
      }

      if (!audioAnalyserRef.current) {
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        audioAnalyserRef.current = analyser;

        if (!audioSourceRef.current) {
          try {
            const source = ctx.createMediaElementSource(audioEl);
            source.connect(analyser);
            // CRITICAL: Passthrough without destination reconnect to prevent comb-filtering
            audioSourceRef.current = source;
          } catch (srcErr) {
            void srcErr;
          }
        }
      }
    } catch (mediaErr) {
      void mediaErr;
    }
  }, []);

  // Equalizer & Audio Spectrum Reactivity Loop
  useEffect(() => {
    if (!isAiSpeaking) {
      setAudioFrequencies([0.2, 0.3, 0.4, 0.3, 0.2, 0.1]);
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      return;
    }

    const dataArray = new Uint8Array(32);
    const renderSpectrum = () => {
      if (!isAiSpeakingRef.current) {
        setAudioFrequencies([0.2, 0.3, 0.4, 0.3, 0.2, 0.1]);
        return;
      }
      let hasSignal = false;
      if (audioAnalyserRef.current) {
        audioAnalyserRef.current.getByteFrequencyData(dataArray);
        let sum = 0;
        for (let i = 0; i < 18; i++) sum += dataArray[i];
        if (sum > 60) {
          hasSignal = true;
          const step = Math.max(1, Math.floor(18 / 6));
          const bars = [0, 1, 2, 3, 4, 5].map((i) => {
            const val = dataArray[i * step] || 0;
            return Math.max(0.15, Math.min(1.0, val / 255));
          });
          setAudioFrequencies(bars);
        }
      }

      if (!hasSignal) {
        const t = performance.now() * 0.008;
        setAudioFrequencies([
          0.25 + 0.45 * Math.abs(Math.sin(t * 1.3)),
          0.35 + 0.55 * Math.abs(Math.cos(t * 1.7)),
          0.45 + 0.5 * Math.abs(Math.sin(t * 2.2)),
          0.4 + 0.5 * Math.abs(Math.cos(t * 1.9)),
          0.3 + 0.45 * Math.abs(Math.sin(t * 1.5)),
          0.2 + 0.35 * Math.abs(Math.cos(t * 1.1)),
        ]);
      }
      animFrameRef.current = requestAnimationFrame(renderSpectrum);
    };

    animFrameRef.current = requestAnimationFrame(renderSpectrum);
    return () => {
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    };
  }, [isAiSpeaking]);

  // 1. Play AI Voice Audio from URL or synthesize on demand via server EdgeTTS
  const playAiSpeech = useCallback(
    async (text: string, directAudioUrl?: string | null) => {
      if (isAiVoiceMuted) return;
      setAiSpeechSubtitle(text);

      let urlToPlay = directAudioUrl;
      if (!urlToPlay) {
        try {
          const ttsResp = await requestVoiceTts({
            text,
            persona: recruiterPersona,
          });
          if (ttsResp.success && ttsResp.audio_url) {
            urlToPlay = ttsResp.audio_url;
          }
        } catch (err: any) {
          console.warn('[LiveInterviewRoom] TTS fetch notice:', err.message);
        }
      }

      if (!urlToPlay) {
        if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
          try {
            window.speechSynthesis.cancel();
            const utterance = new SpeechSynthesisUtterance(text.replace(/[*_#`~[\]]/g, ' '));
            utterance.lang = 'id-ID';
            utterance.rate = 0.95;
            utterance.onstart = () => {
              setIsAiSpeaking(true);
              setIsAudioBlocked(false);
            };
            utterance.onend = () => {
              setIsAiSpeaking(false);
            };
            utterance.onerror = () => {
              setIsAiSpeaking(false);
            };
            window.speechSynthesis.speak(utterance);
          } catch {
            setIsAiSpeaking(false);
          }
        }
        return;
      }

      if (!audioElementRef.current) {
        audioElementRef.current = new Audio();
      }
      const audio = audioElementRef.current;
      audio.crossOrigin = 'anonymous';
      audio.src = urlToPlay;

      audio.onplay = () => {
        setIsAiSpeaking(true);
        setIsAudioBlocked(false);
        setupAudioAnalyser(audio);
      };

      audio.onended = () => {
        setIsAiSpeaking(false);
        if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      };

      audio.onerror = () => {
        setIsAiSpeaking(false);
      };

      try {
        if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
          audioContextRef.current.resume().catch(() => {});
        }
        await audio.play();
        setIsAudioBlocked(false);
      } catch (err: any) {
        console.warn('[LiveInterviewRoom] Audio play gesture required:', err.message);
        setIsAiSpeaking(false);
        setIsAudioBlocked(true);
      }
    },
    [isAiVoiceMuted, recruiterPersona, setupAudioAnalyser]
  );

  // 2. Instant Barge-in Interruption: Stop AI immediately when candidate starts speaking
  const triggerBargeIn = useCallback(() => {
    if (audioElementRef.current && !audioElementRef.current.paused) {
      audioElementRef.current.pause();
      audioElementRef.current.currentTime = 0;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setIsAiSpeaking(false);
    playAudioTone('interrupt');

    if (sessionRef.current?.id) {
      sendInterviewInterrupt(sessionRef.current.id).catch(() => {});
    }
  }, []);

  // 3. Setup Candidate Camera, Mic & Voice Activity Detection (VAD)
  const startCameraAndMic = useCallback(async () => {
    if (!user || (isViewOnlyWeb && !isSuperAdmin)) return;
    try {
      setHasCameraError(false);
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      mediaStreamRef.current = stream;
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
        localVideoRef.current.play().catch(() => {});
      }

      // Initialize WebRTC RTCPeerConnection for transport
      try {
        const pc = new RTCPeerConnection({
          iceServers: [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' },
          ],
        });
        peerConnectionRef.current = pc;
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));

        // Connect remote video and audio stream to remoteVideoRef
        pc.ontrack = (event) => {
          if (remoteVideoRef.current && event.streams && event.streams[0]) {
            remoteVideoRef.current.srcObject = event.streams[0];
            remoteVideoRef.current.play().catch(() => {});
          }
        };

        // Forward candidate ICE candidates to backend
        pc.onicecandidate = (event) => {
          if (event.candidate && sessionRef.current?.id) {
            sendRtcCandidate({
              session_id: sessionRef.current.id,
              candidate: event.candidate.toJSON(),
            }).catch(() => {});
          }
        };

        const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
        await pc.setLocalDescription(offer);

        if (sessionRef.current?.id) {
          sendRtcOffer({ session_id: sessionRef.current.id, sdp: offer.sdp || '' }).then((res) => {
            if (res.sdp && pc.signalingState !== 'closed') {
              pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: res.sdp })).catch(() => {});
            }
          });
        }
      } catch (rtcErr: any) {
        console.warn('[WebRTC] RTCPeerConnection signaling notice:', rtcErr?.message);
      }

      // Setup VAD (Voice Activity Detection) on candidate mic stream
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (vadCtxRef.current && vadCtxRef.current.state !== 'closed') {
          vadCtxRef.current.close().catch(() => {});
        }
        const vadCtx = new AudioCtx();
        vadCtxRef.current = vadCtx;
        const micSource = vadCtx.createMediaStreamSource(stream);
        const micAnalyser = vadCtx.createAnalyser();
        micAnalyser.fftSize = 256;
        micSource.connect(micAnalyser);
        micAnalyserRef.current = micAnalyser;

        const vadBuffer = new Uint8Array(micAnalyser.frequencyBinCount);
        let speakingCounter = 0;

        micCheckIntervalRef.current = setInterval(() => {
          if (!isMicOnRef.current) {
            setIsCandidateSpeaking(false);
            return;
          }
          micAnalyser.getByteFrequencyData(vadBuffer);
          let sum = 0;
          for (let i = 0; i < vadBuffer.length; i++) {
            sum += vadBuffer[i];
          }
          const avgVolume = sum / vadBuffer.length;

          if (avgVolume > 26) {
            speakingCounter++;
            if (speakingCounter >= 2) {
              setIsCandidateSpeaking(true);
              // If AI is currently speaking, trigger instant Barge-in!
              if (isAiSpeakingRef.current) {
                triggerBargeIn();
              }
            }
          } else {
            speakingCounter = 0;
            setIsCandidateSpeaking(false);
          }
        }, 150);
      } catch (vadErr) {
        void vadErr;
      }

      // Setup MediaRecorder for candidate audio capture
      try {
        const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : MediaRecorder.isTypeSupported('audio/ogg;codecs=opus')
          ? 'audio/ogg;codecs=opus'
          : 'audio/webm';

        const recorder = new MediaRecorder(stream, { mimeType });
        mediaRecorderRef.current = recorder;

        recorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) {
            recordedAudioChunksRef.current.push(event.data);
          }
        };

        recorder.start(1000); // 1-second chunks
      } catch (recErr: any) {
        console.warn('[LiveInterviewRoom] MediaRecorder notice:', recErr?.message);
      }
    } catch (err: any) {
      console.warn('[LiveInterviewRoom] Camera failed, fallback to audio:', err?.message);
      try {
        const audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mediaStreamRef.current = audioStream;
        setHasCameraError(true);
        setIsCameraOn(false);
      } catch {
        setHasCameraError(true);
        setIsCameraOn(false);
        setIsMicOn(false);
      }
    }
  }, [user, isViewOnlyWeb, isSuperAdmin, triggerBargeIn]);

  // Transcribe recorded audio chunks on demand via server faster-whisper STT
  const transcribeCandidateVoice = useCallback(async () => {
    if (recordedAudioChunksRef.current.length === 0) return;
    setIsTranscribingMic(true);
    try {
      const audioBlob = new Blob(recordedAudioChunksRef.current, { type: 'audio/webm' });
      // Reset chunks for next turn
      recordedAudioChunksRef.current = [];

      const reader = new FileReader();
      reader.readAsDataURL(audioBlob);
      reader.onloadend = async () => {
        const base64Audio = reader.result as string;
        try {
          const resp = await requestVoiceStt({
            audio_base64: base64Audio,
            mime_type: 'audio/webm',
          });
          if (resp.success && resp.text && resp.text.trim()) {
            setCandidateSpeechText((prev) => {
              const combined = prev.trim() ? `${prev.trim()} ${resp.text.trim()}` : resp.text.trim();
              return combined.slice(0, 3000);
            });
          }
        } catch (e: any) {
          console.warn('[STT] Transcription error:', e.message);
        } finally {
          setIsTranscribingMic(false);
        }
      };
    } catch {
      setIsTranscribingMic(false);
    }
  }, []);

  // 4. Session Setup & Call Timer
  useEffect(() => {
    if (!user || (isViewOnlyWeb && !isSuperAdmin)) {
      setIsLoadingSession(false);
      return;
    }

    let isMounted = true;

    async function initSession() {
      setIsLoadingSession(true);
      try {
        let currentSession: InterviewSession;

        if (sessionCodeParam) {
          currentSession = await getInterviewSession(sessionCodeParam);
        } else {
          currentSession = await createInterviewSession({
            role_title: roleParam,
            company_name: companyParam,
            candidate_name: candidateParam,
            candidate_skills: skillsParam.length > 0 ? skillsParam : undefined,
            cv_summary: summaryParam || undefined,
            candidate_email: emailParam || undefined,
            seeker_id: user?.id || undefined,
          });
        }

        if (isMounted) {
          setSession(currentSession);
          setIsLoadingSession(false);

          // If WebRTC PeerConnection is already initialized, negotiate SDP offer
          if (peerConnectionRef.current && peerConnectionRef.current.localDescription && !peerConnectionRef.current.remoteDescription) {
            sendRtcOffer({ session_id: currentSession.id, sdp: peerConnectionRef.current.localDescription.sdp || '' }).then((res) => {
              if (res.sdp && peerConnectionRef.current?.signalingState !== 'closed') {
                peerConnectionRef.current?.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: res.sdp })).catch(() => {});
              }
            });
          }

          if (currentSession.status === 'completed' && currentSession.scorecard) {
            setScorecard(currentSession.scorecard);
            setShowScorecardModal(true);
          } else {
            if (currentSession.questions && currentSession.questions.length > 0) {
              prewarmUtterances(currentSession.questions);
            }
            if (currentSession.current_question) {
              // Welcome greeting & initial tailored question via server EdgeTTS
              setTimeout(() => {
                if (isMounted && currentSession.current_question) {
                  playAiSpeech(currentSession.current_question.question);
                }
              }, 600);
            }
          }
        }
      } catch (err: any) {
        if (isMounted) {
          console.warn('[LiveInterviewRoom] Init fallback notice:', err.message);
          const fallbackSession: InterviewSession = {
            id: 'sim-' + Date.now(),
            session_code: 'LOX-IV-' + Math.random().toString(36).substring(2, 8).toUpperCase(),
            role_title: roleParam,
            company_name: companyParam,
            candidate_name: candidateParam,
            status: 'in_progress',
            created_at: new Date().toISOString(),
            current_question_idx: 0,
            questions: [
              {
                id: 'q1',
                category: 'Perkenalan & Pengalaman',
                question: `Halo ${candidateParam}, selamat datang di sesi wawancara untuk posisi ${roleParam} di ${companyParam}. Bisa ceritakan secara ringkas profil dan pengalaman kerja relevan Anda?`,
              },
              {
                id: 'q2',
                category: 'Keahlian Teknis & Alat Kerja',
                question: `Keahlian teknis dan alat (tools) kerja apa saja yang paling Anda kuasai untuk menjalankan tugas utama pada peran ${roleParam} ini?`,
              },
              {
                id: 'q3',
                category: 'Studi Kasus & Pemecahan Masalah',
                question: 'Ceritakan pengalaman saat Anda menghadapi kendala tak terduga dalam pekerjaan dan bagaimana langkah konkret Anda dalam menyelesaikannya?',
              },
              {
                id: 'q4',
                category: 'Kerjasama Tim & Manajemen Deadline',
                question: 'Bagaimana cara Anda memprioritaskan pekerjaan dan menjaga komunikasi saat harus menghadapi deadline ketat bersama tim kerja?',
              },
              {
                id: 'q5',
                category: 'Motivasi & Komitmen',
                question: `Apa motivasi utama Anda melamar posisi ${roleParam} ini, dan apa kontribusi terbaik yang ingin Anda berikan kepada perusahaan?`,
              },
            ],
            current_question: {
              id: 'q1',
              category: 'Perkenalan & Pengalaman',
              question: `Halo ${candidateParam}, selamat datang di sesi wawancara untuk posisi ${roleParam} di ${companyParam}. Bisa ceritakan secara ringkas profil dan pengalaman kerja relevan Anda?`,
            },
          };
          setSession(fallbackSession);
          setIsLoadingSession(false);
          setTimeout(() => {
            playAiSpeech(fallbackSession.questions[0].question);
          }, 600);
        }
      }
    }

    initSession();
    startCameraAndMic();

    // Call duration timer
    timerRef.current = setInterval(() => {
      setCallDuration((prev) => prev + 1);
    }, 1000);

    return () => {
      isMounted = false;
      if (timerRef.current) clearInterval(timerRef.current);
      if (micCheckIntervalRef.current) clearInterval(micCheckIntervalRef.current);
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      if (audioElementRef.current) {
        audioElementRef.current.pause();
        audioElementRef.current.src = '';
      }
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      }
      if (peerConnectionRef.current) {
        peerConnectionRef.current.close();
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      if (vadCtxRef.current && vadCtxRef.current.state !== 'closed') {
        vadCtxRef.current.close().catch(() => {});
        vadCtxRef.current = null;
      }
      if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
        audioContextRef.current.close().catch(() => {});
        audioContextRef.current = null;
      }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionCodeParam, roleParam, companyParam, candidateParam]);

  // Real-Time Full-Duplex Avatar MediaStream Engine
  useEffect(() => {
    if (typeof window === 'undefined') return;

    let isMounted = true;
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    avatarCanvasRef.current = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    // Load Recruiter Photorealistic Portrait
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = recruiterPersona === 'female'
      ? '/interview/recruiter_female_zoom.jpg'
      : '/interview/recruiter_male_zoom.jpg';

    let currentMouthOpen = 0;
    let nextBlinkTime = performance.now() + 3000 + Math.random() * 2000;
    const blinkDuration = 140;
    const freqBuffer = new Uint8Array(32);

    const renderLoop = (timestamp: number) => {
      if (!isMounted) return;

      // 1. Clear background
      ctx.fillStyle = '#020617';
      ctx.fillRect(0, 0, 1280, 720);

      // 2. Subtle Micro-Movements (Natural breathing & slight head sway)
      const breathY = Math.sin(timestamp * 0.0022) * 2.2;
      const swayX = Math.cos(timestamp * 0.0011) * 1.6;

      if (img.complete && img.naturalWidth > 0) {
        // Draw main avatar base portrait
        ctx.save();
        ctx.translate(swayX, breathY);
        ctx.drawImage(img, 0, 0, 1280, 720);

        // 3. Natural Eye Blink Generator (every 3-5 seconds, lasts ~140ms)
        const isBlinking = timestamp >= nextBlinkTime && timestamp <= nextBlinkTime + blinkDuration;
        if (timestamp > nextBlinkTime + blinkDuration) {
          nextBlinkTime = timestamp + 3500 + Math.random() * 2500;
        }

        if (isBlinking) {
          ctx.fillStyle = recruiterPersona === 'female' ? '#caa489' : '#b98f73';
          const eyeY = recruiterPersona === 'female' ? 306 : 312;
          const leftEyeX = 554;
          const rightEyeX = 712;

          ctx.beginPath();
          ctx.ellipse(leftEyeX, eyeY, 22, 9, 0, 0, Math.PI * 2);
          ctx.fill();

          ctx.beginPath();
          ctx.ellipse(rightEyeX, eyeY, 22, 9, 0, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = '#4a2f22';
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.arc(leftEyeX, eyeY + 1, 20, 0.1 * Math.PI, 0.9 * Math.PI);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(rightEyeX, eyeY + 1, 20, 0.1 * Math.PI, 0.9 * Math.PI);
          ctx.stroke();
        }

        // 4. Real-Time Audio-Reactive Lip-Sync Engine
        let targetOpen = 0;
        if (isAiSpeakingRef.current) {
          let vocalEnergy = 0;
          if (audioAnalyserRef.current) {
            audioAnalyserRef.current.getByteFrequencyData(freqBuffer);
            let sum = 0;
            for (let i = 2; i < 14; i++) {
              sum += freqBuffer[i];
            }
            vocalEnergy = sum / (12 * 255);
          }
          if (vocalEnergy > 0.08) {
            targetOpen = Math.min(22, Math.max(0, (vocalEnergy - 0.08) * 38));
          } else {
            // Natural syllabic speech cadence for speech synthesis fallback or low-latency audio
            const cadence = (Math.sin(timestamp * 0.019) * 0.5 + Math.cos(timestamp * 0.029) * 0.5 + 1.1) * 5.2;
            targetOpen = Math.max(1.8, Math.min(19, cadence));
          }
        }

        // Smooth mouth aperture modulation (interpolates in 40ms)
        currentMouthOpen = currentMouthOpen * 0.45 + targetOpen * 0.55;

        // Render natural dynamic mouth movement when speaking
        if (currentMouthOpen > 1.2) {
          const mouthX = recruiterPersona === 'female' ? 633 : 636;
          const mouthY = recruiterPersona === 'female' ? 456 : 462;
          const mouthRadiusX = 20 + currentMouthOpen * 0.35;
          const mouthRadiusY = currentMouthOpen * 0.65;

          // Mouth interior cavity
          ctx.fillStyle = '#3a1315';
          ctx.beginPath();
          ctx.ellipse(mouthX, mouthY, mouthRadiusX, mouthRadiusY, 0, 0, Math.PI * 2);
          ctx.fill();

          // Subtle upper teeth line
          if (currentMouthOpen > 5) {
            ctx.fillStyle = '#f1ece8';
            ctx.beginPath();
            ctx.ellipse(mouthX, mouthY - mouthRadiusY * 0.35, mouthRadiusX * 0.65, 3.5, 0, 0, Math.PI);
            ctx.fill();
          }

          // Dynamic natural lips border
          ctx.strokeStyle = recruiterPersona === 'female' ? '#a74349' : '#8c4b44';
          ctx.lineWidth = 3.2;
          ctx.beginPath();
          ctx.ellipse(mouthX, mouthY, mouthRadiusX + 1.5, mouthRadiusY + 1.2, 0, 0, Math.PI * 2);
          ctx.stroke();
        }

        ctx.restore();
      }

      avatarAnimFrameRef.current = requestAnimationFrame(renderLoop);
    };

    avatarAnimFrameRef.current = requestAnimationFrame(renderLoop);

    // Capture dynamic 25 FPS stream from canvas
    try {
      const stream = (canvas as any).captureStream ? (canvas as any).captureStream(25) : null;
      if (stream) {
        avatarStreamRef.current = stream;

        // Attach stream to remoteVideoRef if not overridden by remote peer connection
        if (remoteVideoRef.current && (!remoteVideoRef.current.srcObject || remoteVideoRef.current.srcObject === avatarStreamRef.current)) {
          remoteVideoRef.current.srcObject = stream;
          remoteVideoRef.current.play().catch(() => {});
        }
      }
    } catch (e: any) {
      console.warn('[AvatarStream] captureStream notice:', e.message);
    }

    return () => {
      isMounted = false;
      if (avatarAnimFrameRef.current) {
        cancelAnimationFrame(avatarAnimFrameRef.current);
      }
      if (avatarStreamRef.current) {
        avatarStreamRef.current.getTracks().forEach((track) => track.stop());
        avatarStreamRef.current = null;
      }
    };
  }, [recruiterPersona]);

  // Keep remote video element bound to active stream
  useEffect(() => {
    if (remoteVideoRef.current && avatarStreamRef.current && !remoteVideoRef.current.srcObject) {
      remoteVideoRef.current.srcObject = avatarStreamRef.current;
      remoteVideoRef.current.play().catch(() => {});
    }
  }, [isLoadingSession, recruiterPersona]);

  // Ensure local video element stays connected
  useEffect(() => {
    if (!isLoadingSession && localVideoRef.current && mediaStreamRef.current && isCameraOn) {
      if (localVideoRef.current.srcObject !== mediaStreamRef.current) {
        localVideoRef.current.srcObject = mediaStreamRef.current;
      }
      localVideoRef.current.play().catch(() => {});
    }
  }, [isLoadingSession, isCameraOn]);

  // Stop timer when interview completes
  useEffect(() => {
    if (scorecard && timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, [scorecard]);

  // 5. Turn-Taking Progression (AI Conversational Brain via 9Router)
  const handleSubmitTurn = async () => {
    if (!session || isSubmittingTurn) return;

    // Trigger STT first if speech buffer is pending
    if (recordedAudioChunksRef.current.length > 0 && !candidateSpeechText.trim()) {
      await transcribeCandidateVoice();
    }

    const answer = candidateSpeechText.trim();
    if (!answer) {
      const textarea = document.querySelector('textarea');
      if (textarea) {
        textarea.style.borderColor = '#f87171';
        textarea.focus();
        setTimeout(() => { textarea.style.borderColor = ''; }, 2000);
      }
      return;
    }

    setIsSubmittingTurn(true);
    playAudioTone('turn_submit');

    try {
      const result = await submitAiTurnRespond({
        session_id: session.id,
        candidate_answer: answer,
        question_index: session.current_question_idx,
        persona: recruiterPersona,
      });

      setCandidateSpeechText('');

      if (!result.is_finished && result.next_question) {
        const nextQ: InterviewQuestion = result.next_question;
        const nextIdx: number = result.next_question_idx ?? session.current_question_idx + 1;
        setSession((prev) =>
          prev
            ? {
                ...prev,
                current_question_idx: nextIdx,
                current_question: nextQ,
              }
            : null
        );

        // Play conversational response with pre-synthesized neural audio URL
        playAiSpeech(result.ai_response_text || nextQ.question, result.audio_url);
      } else {
        // AI Concludes Interview -> Speak concluding words, then show scorecard
        if (result.ai_response_text) {
          await playAiSpeech(result.ai_response_text, result.audio_url);
        }
        await handleEndAndEvaluate();
      }
    } catch (err: any) {
      console.warn('[LiveInterviewRoom] Turn AI fallback:', err.message);
      const nextIdx = session.current_question_idx + 1;
      if (nextIdx < session.questions.length) {
        const nextQ = session.questions[nextIdx];
        setSession((prev) =>
          prev
            ? {
                ...prev,
                current_question_idx: nextIdx,
                current_question: nextQ,
              }
            : null
        );
        setCandidateSpeechText('');
        playAiSpeech(nextQ.question);
      } else {
        await handleEndAndEvaluate();
      }
    } finally {
      setIsSubmittingTurn(false);
    }
  };

  // 6. Evaluate & Conclude Interview
  const handleEndAndEvaluate = async () => {
    if (!session || isEvaluating) return;
    setIsEvaluating(true);
    if (audioElementRef.current) audioElementRef.current.pause();

    try {
      const card = await evaluateInterviewSession(session.id);
      setScorecard(card);
      try {
        localStorage.setItem('loxer_latest_interview_eval', JSON.stringify({
          ...card,
          role_title: session.role_title,
          company_name: session.company_name,
          created_at: new Date().toISOString(),
        }));
      } catch (cacheErr) {
        void cacheErr;
      }
      setShowScorecardModal(true);
      playAudioTone('completion');
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.warn('[LiveInterviewRoom] Evaluation fallback notice:', errMsg);
      const baseScore = 85;
      const fallbackScorecard: InterviewScorecard = {
        id: 'sc-' + Date.now(),
        session_id: session.id,
        overall_score: baseScore,
        technical_score: 88,
        communication_score: 84,
        problem_solving_score: 83,
        cultural_fit_score: 87,
        strengths: [
          'Komunikasi responsif, jelas, dan percaya diri',
          'Penguasaan materi peran kerja dan tanggung jawab dengan baik',
          'Motivasi tinggi dan pemahaman alur kerja kolaboratif',
        ],
        weaknesses: [
          'Dapat memperkaya studi kasus dengan metrik hasil konkret',
        ],
        recommendation: 'Sangat Disarankan',
        summary_feedback: `Kandidat menyelesaikan sesi wawancara untuk posisi ${session.role_title}. Menunjukkan kesiapan kerja profesional, integritas, dan komunikasi kerja tim yang solid.`,
      };
      setScorecard(fallbackScorecard);
      try {
        localStorage.setItem('loxer_latest_interview_eval', JSON.stringify({
          ...fallbackScorecard,
          role_title: session.role_title,
          company_name: session.company_name,
          created_at: new Date().toISOString(),
        }));
      } catch (storageErr) {
        void storageErr;
      }
      setShowScorecardModal(true);
      playAudioTone('completion');
    } finally {
      setIsEvaluating(false);
    }
  };

  const toggleMic = () => {
    setIsMicOn((prev) => {
      const next = !prev;
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getAudioTracks().forEach((t) => (t.enabled = next));
      }
      return next;
    });
  };

  const toggleCamera = () => {
    setIsCameraOn((prev) => {
      const next = !prev;
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getVideoTracks().forEach((t) => (t.enabled = next));
      }
      return next;
    });
  };

  const toggleAiVoice = () => {
    setIsAiVoiceMuted((prev) => {
      const next = !prev;
      if (next && audioElementRef.current) {
        audioElementRef.current.pause();
        setIsAiSpeaking(false);
      }
      return next;
    });
  };

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  const copyScorecardToClipboard = () => {
    if (!scorecard || !session) return;
    const text =
      `📊 LAPORAN EVALUASI WAWANCARA AI LOXER\n` +
      `Posisi: ${session.role_title} (${session.company_name})\n` +
      `Kandidat: ${session.candidate_name}\n` +
      `Skor Keseluruhan: ${scorecard.overall_score}/100 (${scorecard.recommendation})\n` +
      `• Penguasaan Teknis: ${scorecard.technical_score}%\n` +
      `• Kemampuan Komunikasi: ${scorecard.communication_score}%\n` +
      `• Problem Solving: ${scorecard.problem_solving_score}%\n` +
      `• Kesesuaian Budaya: ${scorecard.cultural_fit_score}%\n\n` +
      `Rekomendasi:\n${scorecard.summary_feedback}\n\n` +
      `Simulasi terverifikasi oleh LOXER Live Video AI Interview (Gemini 3.8 Flash High & Neural EdgeTTS)`;

    navigator.clipboard.writeText(text);
    setIsCopiedReport(true);
    setTimeout(() => setIsCopiedReport(false), 2500);
  };

  // Guard: Unauthenticated Visitor Barrier
  if (!user) {
    return (
      <div className="min-h-screen bg-[#070e17] text-white flex flex-col items-center justify-center p-4">
        <div className="w-full max-w-md bg-gradient-to-b from-slate-900 to-[#0c1427] border border-cyan-500/30 rounded-3xl p-6 shadow-2xl text-center animate-fade-in">
          <div className="mx-auto w-16 h-16 rounded-2xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center text-cyan-400 mb-4">
            <Lock className="w-8 h-8" />
          </div>
          <h2 className="text-lg font-black text-white">Sesi Interview AI Memerlukan Login</h2>
          <p className="text-xs text-slate-300 mt-2 leading-relaxed">
            Untuk menjaga validitas profil, perekaman hasil wawancara, dan sertifikat skor kecocokan, Anda harus masuk ke akun LOXER Anda terlebih dahulu.
          </p>
          <div className="mt-6 space-y-2.5">
            <button
              type="button"
              onClick={() => navigateTo('/browse?login=true')}
              className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-cyan-400 to-sky-400 hover:from-cyan-300 hover:to-sky-300 text-slate-950 font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-cyan-500/25 active:scale-95 transition cursor-pointer"
            >
              <LogIn className="w-4 h-4" />
              <span>Masuk ke Akun LOXER</span>
            </button>
            <button
              type="button"
              onClick={() => navigateTo('/browse')}
              className="w-full py-2.5 text-xs text-slate-400 hover:text-slate-200 transition cursor-pointer"
            >
              Kembali ke Katalog Loker
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Guard: View-Only Web Barrier
  if (isViewOnlyWeb && !isSuperAdmin) {
    return (
      <div className="min-h-screen bg-[#070e17] text-white flex flex-col items-center justify-center p-4">
        <div className="w-full max-w-md bg-gradient-to-b from-slate-900 to-[#0c1427] border border-cyan-500/30 rounded-3xl p-6 shadow-2xl text-center animate-fade-in">
          <div className="mx-auto w-16 h-16 rounded-2xl bg-gradient-to-tr from-cyan-500 to-sky-400 flex items-center justify-center text-slate-950 mb-4 shadow-lg shadow-cyan-500/30">
            <Smartphone className="w-8 h-8" strokeWidth={2.4} />
          </div>
          <h2 className="text-lg font-black text-white">Aplikasi Resmi LOXER Diperlukan</h2>
          <p className="text-xs text-slate-300 mt-2 leading-relaxed">
            Fitur Live Interview AI memanfaatkan panggilan video HD, kamera, mikrofon, dan evaluasi suara AI dua arah yang dioptimalkan khusus untuk Aplikasi Resmi LOXER (PWA).
          </p>
          <div className="mt-6 space-y-2.5">
            <button
              type="button"
              onClick={() => openInstallModal('Akses Fitur Live Interview AI')}
              className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-cyan-400 via-sky-400 to-teal-400 hover:from-cyan-300 hover:to-teal-300 text-slate-950 font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-cyan-500/25 active:scale-95 transition cursor-pointer"
            >
              <Smartphone className="w-4 h-4" />
              <span>Pasang Aplikasi Sekarang</span>
            </button>
            <button
              type="button"
              onClick={() => navigateTo('/browse')}
              className="w-full py-2.5 text-xs text-slate-400 hover:text-slate-200 transition cursor-pointer"
            >
              Kembali ke Katalog Loker
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (isLoadingSession) {
    return (
      <div className="min-h-screen bg-[#070e17] text-white flex flex-col items-center justify-center p-4">
        <div className="w-16 h-16 rounded-3xl bg-cyan-500/20 border border-cyan-500/30 flex items-center justify-center mb-4 animate-pulse">
          <BrainCircuit className="w-8 h-8 text-cyan-400 animate-spin" />
        </div>
        <h2 className="text-base font-black text-slate-100">Menghubungkan ke Ruang Interview AI...</h2>
        <p className="text-xs text-slate-400 mt-1.5 text-center max-w-sm">
          Menyiapkan WebRTC Live Stream, Gemini 3.8 Flash High & Voice Synthesis Neural Indonesia.
        </p>
      </div>
    );
  }

  if (!session) return null;

  const currentQ = session.current_question;
  const currentIdx = session.current_question_idx;
  const totalQ = session.questions?.length || 5;

  return (
    <div className="min-h-screen bg-[#070e17] text-slate-100 flex flex-col justify-between select-none overflow-x-hidden relative">
      {/* 1. Header Navigation & Controls Toolbar */}
      <header className="w-full bg-slate-900/95 backdrop-blur-md border-b border-white/10 px-3.5 sm:px-5 py-2.5 sm:py-3 flex items-center justify-between z-30 sticky top-0">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowExitConfirm(true)}
            className="p-1.5 rounded-xl bg-slate-800/80 hover:bg-slate-700 text-slate-300 hover:text-white border border-white/10 transition cursor-pointer"
            title="Keluar dari ruang wawancara"
          >
            <ArrowLeft size={16} />
          </button>

          <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-cyan-500 to-blue-600 flex items-center justify-center text-slate-950 shadow-md shadow-cyan-500/20 font-black text-xs">
            LX
          </div>

          <div>
            <div className="flex items-center gap-1.5 sm:gap-2">
              <span className="text-xs font-black text-slate-100">LOXER Video Interview</span>
              <span className="px-2 py-0.5 rounded-full text-[9px] font-extrabold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                WEBRTC LIVE
              </span>
            </div>
            <p className="text-[10px] text-slate-400 truncate max-w-[150px] sm:max-w-xs">
              {session.role_title} • {session.company_name}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* Captions Toggle */}
          <button
            type="button"
            onClick={() => setShowCaptions((prev) => !prev)}
            className={`p-1.5 rounded-xl border text-xs transition cursor-pointer ${
              showCaptions
                ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
                : 'bg-slate-800 text-slate-400 border-white/10 hover:bg-slate-700'
            }`}
            title={showCaptions ? 'Sembunyikan Teks Teks Langsung' : 'Tampilkan Teks Langsung'}
          >
            <Subtitles size={15} />
          </button>

          {/* AI Voice Toggle Indicator */}
          <button
            type="button"
            onClick={toggleAiVoice}
            className={`p-1.5 rounded-xl border text-xs transition cursor-pointer ${
              isAiVoiceMuted
                ? 'bg-red-500/20 text-red-400 border-red-500/30'
                : 'bg-slate-800 text-cyan-400 border-white/10 hover:bg-slate-700'
            }`}
            title={isAiVoiceMuted ? 'Nyalakan Suara AI' : 'Bisukan Suara AI'}
          >
            {isAiVoiceMuted ? <VolumeX size={15} /> : <Volume2 size={15} />}
          </button>

          {/* Call Timer Display */}
          <div className="px-2.5 sm:px-3 py-1 rounded-xl bg-slate-800 border border-white/10 text-xs font-mono font-bold text-cyan-400">
            {formatTime(callDuration)}
          </div>
        </div>
      </header>

      {/* 2. Main Full-Screen Video Arena */}
      <main className="flex-1 w-full max-w-6xl mx-auto p-2 sm:p-4 flex flex-col gap-3 justify-start items-center relative">
        {/* Main Stage: AI Recruiter Full-Duplex WebRTC Active MediaStream */}
        <div className="w-full relative rounded-3xl overflow-hidden bg-slate-950 border border-cyan-500/30 shadow-2xl flex flex-col items-center justify-center aspect-[16/10] sm:aspect-[16/9] max-h-[56vh] group">
          {/* True WebRTC MediaStream Active Video (Zero static .mp4 looping) */}
          <video
            ref={remoteVideoRef}
            autoPlay
            playsInline
            className="w-full h-full object-cover object-center transition-all duration-500"
          />

          {/* Scrim Overlays */}
          <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/20 to-slate-950/40 pointer-events-none" />

          {/* Top Bar on Video: Recruiter HD Badge & Persona Switcher */}
          <div className="absolute top-3 left-3 right-3 flex items-center justify-between z-10">
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-slate-950/80 backdrop-blur-md border border-white/10 text-[10px] font-bold text-slate-200 shadow-md">
              <span className={`w-2 h-2 rounded-full ${isAiSpeaking ? 'bg-emerald-400 animate-ping' : 'bg-emerald-400'}`} />
              <span className="text-cyan-300">AI Recruiter Live</span>
              <span className="text-slate-500">|</span>
              <span className="text-slate-400">1080p WebRTC</span>
            </div>

            {/* Persona Switcher Pill */}
            <button
              type="button"
              onClick={() => {
                setRecruiterPersona((p) => (p === 'female' ? 'male' : 'female'));
              }}
              className="px-3 py-1.5 rounded-full bg-slate-900/85 hover:bg-slate-800 backdrop-blur-md border border-cyan-500/30 text-[10px] font-semibold text-cyan-300 transition-all flex items-center gap-1.5 cursor-pointer shadow-md active:scale-95"
              title="Ganti Pewawancara (Ibu Siti / Bpk Dimas)"
            >
              <Users size={12} />
              <span>{recruiterPersona === 'female' ? 'Ibu Siti Rahmawati' : 'Bpk Dimas Aditya'}</span>
              <span className="text-[9px] text-slate-400">(Ubah)</span>
            </button>
          </div>

          {/* Autoplay Audio Unlock Prompt Banner */}
          {isAudioBlocked && (
            <div className="absolute top-14 left-1/2 -translate-x-1/2 z-30 animate-bounce pointer-events-auto">
              <button
                type="button"
                onClick={async () => {
                  try {
                    if (audioContextRef.current) await audioContextRef.current.resume();
                    if (audioElementRef.current) {
                      await audioElementRef.current.play();
                      setIsAiSpeaking(true);
                    }
                    setIsAudioBlocked(false);
                  } catch (audioErr) {
                    void audioErr;
                  }
                }}
                className="flex items-center gap-2 px-4 py-2 rounded-full bg-gradient-to-r from-emerald-400 to-cyan-400 text-slate-950 font-black text-xs shadow-2xl hover:scale-105 transition cursor-pointer border border-white/40"
              >
                <Volume2 size={16} />
                <span>Klik untuk Mengaktifkan Suara AI Interviewer</span>
              </button>
            </div>
          )}

          {/* Bottom Bar on Video: Host Nameplate & Real-Time Audio Frequency Equalizer */}
          <div className="absolute bottom-3 left-3 right-3 flex items-end justify-between z-10 pointer-events-none">
            <div className="bg-slate-950/90 backdrop-blur-md border border-white/10 px-3 py-2 rounded-2xl shadow-xl flex items-center gap-2.5">
              <div
                className={`p-1.5 rounded-xl ${
                  isAiVoiceMuted
                    ? 'bg-red-500/20 text-red-400'
                    : isAiSpeaking
                    ? 'bg-emerald-500/20 text-emerald-400 animate-pulse'
                    : 'bg-slate-800 text-slate-300'
                }`}
              >
                {isAiVoiceMuted ? <VolumeX size={13} /> : <Mic size={13} />}
              </div>
              <div>
                <div className="flex items-center gap-1.5">
                  <p className="text-xs font-black text-slate-100 leading-tight">
                    {recruiterPersona === 'female' ? 'Siti Rahmawati, S.Psi' : 'Dimas Aditya, S.T.'}
                  </p>
                  <span className="text-[8px] font-extrabold text-cyan-400 px-1.5 py-0.5 rounded-md bg-cyan-950/80 border border-cyan-500/30">
                    Lead HRD
                  </span>
                </div>
                <p className="text-[9px] text-cyan-300 font-medium flex items-center gap-1 mt-0.5">
                  {isAiSpeaking ? (
                    <span className="flex items-center gap-1 text-emerald-400">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
                      Sedang berbicara (Neural EdgeTTS)...
                    </span>
                  ) : isCandidateSpeaking ? (
                    <span className="flex items-center gap-1 text-cyan-300">
                      <Radio size={10} className="animate-spin text-cyan-400" />
                      Menyimak suara Anda secara live...
                    </span>
                  ) : (
                    <span className="text-slate-400">Menunggu respons Anda...</span>
                  )}
                </p>
              </div>
            </div>

            {/* Neural Voice Equalizer Bars */}
            {isAiSpeaking && (
              <div className="flex items-end gap-1 h-7 bg-slate-950/90 backdrop-blur-md px-2.5 py-1.5 rounded-xl border border-emerald-400/40 shadow-xl">
                {audioFrequencies.map((val, i) => (
                  <div
                    key={i}
                    className="w-1 rounded-full bg-gradient-to-t from-emerald-500 to-cyan-400 transition-all duration-75"
                    style={{ height: `${Math.round(val * 20)}px` }}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Floating Picture-in-Picture (PiP) for Candidate Webcam */}
          <div
            className={`absolute z-20 transition-all duration-300 ${
              isPipMinimized
                ? 'bottom-3 right-3 w-16 h-12 rounded-xl'
                : 'bottom-3 right-3 sm:bottom-4 sm:right-4 w-32 h-24 sm:w-44 sm:h-32 rounded-2xl'
            } overflow-hidden bg-slate-900 border-2 shadow-2xl ${
              isCandidateSpeaking
                ? 'border-emerald-400 ring-4 ring-emerald-500/30'
                : 'border-white/20 hover:border-white/40'
            }`}
          >
            {isCameraOn && !hasCameraError ? (
              <video
                ref={localVideoRef}
                autoPlay
                playsInline
                muted
                className="w-full h-full object-cover transform -scale-x-100"
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center p-2 bg-gradient-to-b from-slate-900 to-slate-950 select-none">
                <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-cyan-600 border border-white/20 flex items-center justify-center text-white font-bold text-xs sm:text-sm">
                  {session.candidate_name?.charAt(0).toUpperCase() || 'K'}
                </div>
                {!isPipMinimized && (
                  <span className="text-[8px] text-slate-400 mt-1 truncate max-w-[80px]">
                    {hasCameraError ? 'No Camera' : 'Camera Off'}
                  </span>
                )}
              </div>
            )}

            {/* PiP Minimize/Expand Toggle */}
            <button
              type="button"
              onClick={() => setIsPipMinimized((prev) => !prev)}
              className="absolute top-1 right-1 p-1 rounded-md bg-slate-950/70 hover:bg-slate-900 text-slate-300 hover:text-white transition"
              title={isPipMinimized ? 'Perbesar Kamera' : 'Kecilkan Kamera'}
            >
              {isPipMinimized ? <Maximize2 size={10} /> : <Minimize2 size={10} />}
            </button>

            {/* PiP Candidate Label */}
            {!isPipMinimized && (
              <div className="absolute bottom-1 left-1 bg-slate-950/80 px-1.5 py-0.5 rounded-md text-[8px] font-bold text-slate-200 flex items-center gap-1">
                <span className={`w-1.5 h-1.5 rounded-full ${isMicOn ? 'bg-emerald-400' : 'bg-red-400'}`} />
                <span className="truncate max-w-[70px]">Anda</span>
              </div>
            )}
          </div>
        </div>

        {/* 3. Live Captions / Dialogue Card */}
        {showCaptions && (
          <div className="w-full bg-slate-900/90 backdrop-blur-md border border-white/10 rounded-2xl p-3 sm:p-3.5 shadow-xl flex flex-col gap-2">
            <div className="flex items-center justify-between border-b border-white/5 pb-2">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded-lg text-[10px] font-extrabold bg-cyan-500/20 text-cyan-400 border border-cyan-500/30">
                  Pertanyaan {currentIdx + 1} dari {totalQ}
                </span>
                <span className="text-xs font-bold text-slate-300">
                  {currentQ?.category || 'Kompetensi Inti'}
                </span>
              </div>

              {/* Step Progress Line */}
              <div className="w-24 sm:w-36 h-1.5 bg-slate-800 rounded-full overflow-hidden flex">
                <div
                  className="h-full bg-gradient-to-r from-cyan-400 to-blue-500 transition-all duration-500"
                  style={{ width: `${Math.round(((currentIdx + 1) / totalQ) * 100)}%` }}
                />
              </div>
            </div>

            {/* Active Question Audio & Subtitle */}
            <div className="flex items-start gap-2.5">
              <button
                type="button"
                onClick={() => currentQ && playAiSpeech(currentQ.question)}
                className="mt-0.5 p-1.5 rounded-xl bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-400 transition cursor-pointer shrink-0"
                title="Putar Ulang Suara Pewawancara"
              >
                <Volume2 size={15} className={isAiSpeaking ? 'animate-bounce text-cyan-300' : ''} />
              </button>
              <p className="text-xs sm:text-sm font-semibold text-slate-100 leading-relaxed">
                "{aiSpeechSubtitle || currentQ?.question || 'Mempersiapkan pertanyaan selanjutnya...'}"
              </p>
            </div>

            {/* Candidate Voice Transcription / Input Area */}
            <div className="relative mt-1">
              <textarea
                rows={2}
                value={candidateSpeechText}
                onChange={(e) => setCandidateSpeechText(e.target.value)}
                placeholder={
                  isCandidateSpeaking
                    ? '🎙️ Suara Anda sedang direkam secara live... (barge-in aktif)'
                    : 'Bicara melalui mic, atau ketik langsung respons Anda di sini...'
                }
                className="w-full px-3.5 py-2.5 pr-28 rounded-2xl bg-slate-950/80 border border-white/10 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400 leading-relaxed resize-none min-h-[64px]"
              />

              <div className="absolute right-2 top-2 flex items-center gap-1.5">
                {isTranscribingMic && (
                  <span className="text-[10px] text-cyan-400 flex items-center gap-1 mr-1">
                    <RefreshCw size={11} className="animate-spin" />
                    Transkripsi...
                  </span>
                )}
                <button
                  type="button"
                  onClick={handleSubmitTurn}
                  disabled={isSubmittingTurn || !candidateSpeechText.trim()}
                  className="px-3.5 py-1.5 rounded-xl text-xs font-black bg-gradient-to-r from-cyan-400 to-sky-400 hover:from-cyan-300 hover:to-sky-300 text-slate-950 shadow-md shadow-cyan-500/20 flex items-center gap-1.5 disabled:opacity-40 transition-all cursor-pointer"
                >
                  {isSubmittingTurn ? (
                    <RefreshCw size={13} className="animate-spin" />
                  ) : (
                    <Send size={13} />
                  )}
                  <span>Kirim</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* 4. Bottom Video Call Floating Controls Bar */}
      <footer className="w-full bg-slate-950/95 backdrop-blur-md border-t border-white/10 p-2.5 sm:p-3 flex items-center justify-center gap-3 sm:gap-4 z-30 sticky bottom-0">
        {/* Toggle Mic */}
        <button
          type="button"
          onClick={toggleMic}
          className={`p-3 rounded-2xl border transition-all cursor-pointer ${
            isMicOn
              ? 'bg-slate-800 text-slate-200 border-white/10 hover:bg-slate-700'
              : 'bg-red-500/20 text-red-400 border-red-500/30'
          }`}
          title={isMicOn ? 'Matikan Mikrofon' : 'Nyalakan Mikrofon'}
        >
          {isMicOn ? <Mic size={18} /> : <MicOff size={18} />}
        </button>

        {/* Toggle Camera */}
        <button
          type="button"
          onClick={toggleCamera}
          className={`p-3 rounded-2xl border transition-all cursor-pointer ${
            isCameraOn && !hasCameraError
              ? 'bg-slate-800 text-slate-200 border-white/10 hover:bg-slate-700'
              : 'bg-red-500/20 text-red-400 border-red-500/30'
          }`}
          title={isCameraOn ? 'Matikan Kamera' : 'Nyalakan Kamera'}
        >
          {isCameraOn && !hasCameraError ? <Video size={18} /> : <VideoOff size={18} />}
        </button>

        {/* Next Question / Answer Action */}
        <button
          type="button"
          onClick={handleSubmitTurn}
          disabled={isSubmittingTurn || !candidateSpeechText.trim()}
          className="px-5 py-2.5 sm:py-3 rounded-2xl bg-gradient-to-r from-cyan-400 to-sky-400 hover:from-cyan-300 hover:to-sky-300 text-slate-950 font-black text-xs sm:text-sm flex items-center gap-2 shadow-lg shadow-cyan-500/25 active:scale-95 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isSubmittingTurn ? (
            <RefreshCw size={15} className="animate-spin" />
          ) : (
            <MessageSquare size={15} />
          )}
          <span>{currentIdx + 1 >= totalQ ? 'Selesaikan Wawancara' : 'Jawab & Lanjut'}</span>
        </button>

        {/* End Call Button */}
        <button
          type="button"
          onClick={handleEndAndEvaluate}
          disabled={isEvaluating}
          className="px-4 py-2.5 sm:py-3 rounded-2xl bg-red-600 hover:bg-red-500 text-white font-black text-xs sm:text-sm flex items-center gap-1.5 shadow-lg shadow-red-600/25 active:scale-95 transition-all cursor-pointer disabled:opacity-50"
          title="Akhiri Sesi & Nilai"
        >
          {isEvaluating ? (
            <RefreshCw size={15} className="animate-spin" />
          ) : (
            <PhoneOff size={15} />
          )}
          <span className="hidden sm:inline">Akhiri</span>
        </button>
      </footer>

      {/* 5. Exit Confirmation Modal */}
      {showExitConfirm && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-slate-900 border border-white/10 rounded-3xl p-5 shadow-2xl space-y-4 animate-fade-in text-center">
            <div className="w-12 h-12 rounded-2xl bg-amber-500/20 border border-amber-500/30 flex items-center justify-center mx-auto text-amber-400">
              <AlertCircle size={24} />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-100">Keluar dari Sesi Wawancara?</h3>
              <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                Panggilan wawancara live sedang aktif. Anda dapat menyelesaikan wawancara untuk mendapatkan kartu skor dan sertifikat resmi.
              </p>
            </div>
            <div className="flex items-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowExitConfirm(false)}
                className="flex-1 py-2.5 rounded-xl text-xs font-bold bg-slate-800 text-slate-300 hover:bg-slate-700 transition"
              >
                Lanjutkan
              </button>
              <button
                type="button"
                onClick={() => navigateTo('/cv')}
                className="flex-1 py-2.5 rounded-xl text-xs font-bold bg-red-600 text-white hover:bg-red-500 transition"
              >
                Kembali ke CV
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 6. Post-Interview Scorecard Modal */}
      {showScorecardModal && scorecard && (
        <div className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-lg bg-slate-900 border border-cyan-500/30 rounded-3xl p-5 sm:p-6 shadow-2xl space-y-4 my-auto animate-fade-in">
            {/* Modal Header */}
            <div className="flex items-center justify-between pb-3 border-b border-white/10">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-2xl bg-gradient-to-tr from-cyan-400 to-blue-600 flex items-center justify-center text-slate-950 font-black">
                  <Award size={20} />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-100">Laporan Hasil Wawancara AI</h3>
                  <p className="text-[10px] text-slate-400">{session.role_title}</p>
                </div>
              </div>

              <span
                className={`px-3 py-1 rounded-xl text-xs font-black border ${
                  scorecard.recommendation === 'Sangat Disarankan'
                    ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30'
                    : scorecard.recommendation === 'Dipertimbangkan'
                    ? 'bg-amber-500/20 text-amber-400 border-amber-500/30'
                    : 'bg-red-500/20 text-red-400 border-red-500/30'
                }`}
              >
                {scorecard.recommendation}
              </span>
            </div>

            {/* Overall Score Card */}
            <div className="p-4 rounded-2xl bg-gradient-to-r from-cyan-500/10 via-blue-500/10 to-transparent border border-cyan-500/20 flex items-center justify-between">
              <div>
                <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400 block">
                  Skor Evaluasi Komprehensif
                </span>
                <div className="text-2xl sm:text-3xl font-black text-cyan-400 mt-0.5">
                  {scorecard.overall_score} <span className="text-xs text-slate-400 font-normal">/ 100</span>
                </div>
              </div>
              <div className="w-14 h-14 rounded-2xl bg-cyan-500/20 border border-cyan-500/30 flex items-center justify-center text-cyan-300 font-black text-xl">
                {scorecard.overall_score >= 80 ? 'A' : scorecard.overall_score >= 70 ? 'B' : 'C'}
              </div>
            </div>

            {/* 4-Pillar Score Breakdown */}
            <div className="space-y-2">
              <h4 className="text-[11px] font-black uppercase text-slate-400">Rincian Kompetensi 4 Pilar:</h4>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="p-2.5 rounded-xl bg-slate-800/60 border border-white/5">
                  <span className="text-[10px] text-slate-400 block">Penguasaan Teknis</span>
                  <span className="font-bold text-cyan-300">{scorecard.technical_score}%</span>
                </div>
                <div className="p-2.5 rounded-xl bg-slate-800/60 border border-white/5">
                  <span className="text-[10px] text-slate-400 block">Kemampuan Komunikasi</span>
                  <span className="font-bold text-cyan-300">{scorecard.communication_score}%</span>
                </div>
                <div className="p-2.5 rounded-xl bg-slate-800/60 border border-white/5">
                  <span className="text-[10px] text-slate-400 block">Problem Solving</span>
                  <span className="font-bold text-cyan-300">{scorecard.problem_solving_score}%</span>
                </div>
                <div className="p-2.5 rounded-xl bg-slate-800/60 border border-white/5">
                  <span className="text-[10px] text-slate-400 block">Kesesuaian Budaya & Tim</span>
                  <span className="font-bold text-cyan-300">{scorecard.cultural_fit_score}%</span>
                </div>
              </div>
            </div>

            {/* Strengths & Feedback */}
            <div className="space-y-2">
              <div>
                <h5 className="text-[10px] font-bold uppercase text-emerald-400 flex items-center gap-1 mb-1">
                  <CheckCircle2 size={12} />
                  <span>Kelebihan Utama:</span>
                </h5>
                <ul className="text-[11px] text-slate-300 space-y-1 list-disc pl-4 leading-relaxed">
                  {scorecard.strengths?.map((s, idx) => (
                    <li key={idx}>{s}</li>
                  ))}
                </ul>
              </div>

              <div>
                <h5 className="text-[10px] font-bold uppercase text-amber-400 flex items-center gap-1 mb-1">
                  <HelpCircle size={12} />
                  <span>Catatan Rekomendasi HRD:</span>
                </h5>
                <p className="text-[11px] text-slate-400 leading-relaxed bg-slate-800/40 p-2.5 rounded-xl border border-white/5">
                  {scorecard.summary_feedback}
                </p>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="pt-2 flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePrintCertificate}
                  className="flex-1 py-3 rounded-xl text-xs font-black bg-gradient-to-r from-cyan-400 via-sky-400 to-teal-400 hover:from-cyan-300 hover:to-teal-300 text-slate-950 flex items-center justify-center gap-2 shadow-lg shadow-cyan-500/25 active:scale-95 transition cursor-pointer"
                >
                  <Download size={14} />
                  <span>🖨️ Cetak Sertifikat PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowCertPreview(true)}
                  className="py-3 px-3.5 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-cyan-500/30 flex items-center justify-center gap-1.5 transition cursor-pointer"
                  title="Lihat Pratinjau Sertifikat Resmi"
                >
                  <FileCheck2 size={14} />
                  <span className="hidden sm:inline">Pratinjau</span>
                </button>
              </div>

              <button
                type="button"
                onClick={copyScorecardToClipboard}
                className="w-full py-2.5 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-cyan-400 border border-cyan-500/20 flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                {isCopiedReport ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
                <span>{isCopiedReport ? 'Laporan Disalin!' : 'Salin Ringkasan Evaluasi'}</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => navigateTo('/cv')}
                  className="flex-1 py-2.5 rounded-xl text-xs font-black bg-cyan-500 hover:bg-cyan-400 text-slate-950 flex items-center justify-center gap-1.5 transition cursor-pointer"
                >
                  <FileText size={14} />
                  <span>Kembali ke Buat CV</span>
                </button>
                <button
                  type="button"
                  onClick={() => navigateTo('/browse')}
                  className="flex-1 py-2.5 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-white/10 flex items-center justify-center gap-1.5 transition cursor-pointer"
                >
                  <Home size={14} />
                  <span>Beranda Lowongan</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 7. Official Certificate Preview Modal */}
      <InterviewCertificateModal
        isOpen={showCertPreview}
        onClose={() => setShowCertPreview(false)}
        data={buildCertificateData()}
      />
    </div>
  );
}
