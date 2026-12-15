import {
  queryOne,
  queryAll,
  execute,
} from '../localDb.js';
import crypto from 'node:crypto';
import {
  generateInterviewQuestions,
  evaluateInterviewTranscript,
  synthesizeSpeechAudio,
  transcribeAudioBuffer,
  generateAiTurnResponse,
  handleRtcSignalingOffer,
  handleRtcSignalingCandidate,
  handleInterviewInterrupt,
} from '../interviewService.js';
import {
  verifyUserToken,
  parseJsonBody,
  sendJson,
  verifyAdminRequest,
} from './shared.js';

function isInterviewSessionOwner(session, authUser) {
  if (!session || !authUser?.id) return false;
  if (session.seeker_id && session.seeker_id === authUser.id) return true;
  if (session.seeker_id) {
    const prof = queryOne('SELECT user_id FROM seeker_profiles WHERE id = ?', [session.seeker_id]);
    if (prof && prof.user_id === authUser.id) return true;
  }
  if (session.candidate_email && authUser.email && session.candidate_email.trim().toLowerCase() === authUser.email.trim().toLowerCase()) {
    return true;
  }
  if (session.job_id) {
    const job = queryOne('SELECT company_id FROM job_listings WHERE id = ?', [session.job_id]);
    if (job?.company_id) {
      const comp = queryOne('SELECT id FROM companies WHERE id = ? AND user_id = ?', [job.company_id, authUser.id]);
      const mem = queryOne('SELECT id FROM company_members WHERE company_id = ? AND user_id = ?', [job.company_id, authUser.id]);
      if (comp || mem) return true;
    }
  }
  return false;
}

function authorizeInterviewCaller(req, res, sessionIdOrCode = null) {
  const authUser = verifyUserToken(req);
  const adminCheck = verifyAdminRequest(req);
  if (!authUser && !adminCheck.ok) {
    sendJson(res, 401, { error: 'Autentikasi akun LOXER diperlukan untuk mengakses layanan wawancara AI.' });
    return { ok: false };
  }

  if (sessionIdOrCode !== null) {
    const session = queryOne(
      'SELECT * FROM interview_sessions WHERE session_code = ? OR id = ?',
      [sessionIdOrCode, sessionIdOrCode]
    );
    if (!session) {
      sendJson(res, 404, { error: 'Sesi wawancara tidak ditemukan' });
      return { ok: false };
    }
    if (!adminCheck.ok && !isInterviewSessionOwner(session, authUser)) {
      sendJson(res, 403, { error: 'Akses ditolak: Anda tidak berwenang mengakses sesi wawancara ini.' });
      return { ok: false };
    }
    return { ok: true, authUser, adminCheck, session };
  }

  return { ok: true, authUser, adminCheck, session: null };
}

export async function handleCreateInterviewSession(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
  const authUser = verifyUserToken(req);
  const adminCheck = verifyAdminRequest(req);
  if (!authUser && !adminCheck.ok) {
    return sendJson(res, 401, { error: 'Autentikasi akun LOXER diperlukan untuk memulai sesi wawancara AI.' });
  }

  const body = await parseJsonBody(req);
  let {
    role_title = 'Staf Operasional',
    company_name = 'Mitra LOXER',
    candidate_name = 'Kandidat',
    candidate_email = '',
    cv_summary = '',
    candidate_skills = [],
    seeker_id = null,
    job_id = null,
  } = body || {};

  if (authUser && !adminCheck.ok) {
    if (seeker_id && seeker_id !== authUser.id) {
      const ownProf = queryOne('SELECT id FROM seeker_profiles WHERE id = ? AND user_id = ?', [seeker_id, authUser.id]);
      let ownJob = false;
      if (job_id) {
        const job = queryOne('SELECT company_id FROM job_listings WHERE id = ?', [job_id]);
        if (job?.company_id) {
          ownJob = Boolean(
            queryOne('SELECT id FROM companies WHERE id = ? AND user_id = ?', [job.company_id, authUser.id]) ||
            queryOne('SELECT id FROM company_members WHERE company_id = ? AND user_id = ?', [job.company_id, authUser.id])
          );
        }
      }
      if (!ownProf && !ownJob) {
        return sendJson(res, 403, { error: 'Akses ditolak: Tidak dapat membuat sesi wawancara untuk pengguna lain.' });
      }
    }
    if (!seeker_id) seeker_id = authUser.id;
    if ((!candidate_name || candidate_name === 'Kandidat') && authUser.user_metadata?.full_name) {
      candidate_name = authUser.user_metadata.full_name;
    }
    if (!candidate_email && authUser.email) {
      candidate_email = authUser.email;
    }
  }

  const sessionId = crypto.randomUUID();
  const sessionCode = `LOX-IV-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  // Generate 5 questions via Gemini 3.8 Flash High
  const questions = await generateInterviewQuestions({
    roleTitle: role_title,
    companyName: company_name,
    candidateName: candidate_name,
    cvSummary: cv_summary,
    candidateSkills: candidate_skills,
  });

  execute(
    `INSERT INTO interview_sessions (id, session_code, seeker_id, job_id, role_title, company_name, candidate_name, candidate_email, questions_json, current_question_idx, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'in_progress')`,
    [
      sessionId,
      sessionCode,
      seeker_id,
      job_id,
      role_title,
      company_name,
      candidate_name,
      candidate_email,
      JSON.stringify(questions),
    ]
  );

  // Record initial welcome question
  const initialTranscriptId = crypto.randomUUID();
  const firstQuestion = questions[0] || { question: 'Selamat datang di sesi wawancara LOXER.' };
  execute(
    `INSERT INTO interview_transcripts (id, session_id, speaker, message, question_index)
     VALUES (?, ?, 'ai', ?, 0)`,
    [initialTranscriptId, sessionId, firstQuestion.question]
  );

  return sendJson(res, 201, {
    success: true,
    session: {
      id: sessionId,
      session_code: sessionCode,
      seeker_id: seeker_id || null,
      job_id: job_id || null,
      role_title,
      company_name,
      candidate_name,
      candidate_email: candidate_email || '',
      questions,
      current_question_idx: 0,
      current_question: firstQuestion,
      status: 'in_progress',
      created_at: new Date().toISOString(),
    },
  });
}

export async function handleGetInterviewSession(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const code = url.searchParams.get('code') || url.pathname.split('/').pop();
  if (!code) return sendJson(res, 400, { error: 'Kode sesi wawancara wajib diisi' });

  const auth = authorizeInterviewCaller(req, res, code);
  if (!auth.ok) return;
  const session = auth.session;

  let questions = [];
  try { questions = JSON.parse(session.questions_json || '[]'); } catch {}
  const transcripts = queryAll(
    `SELECT * FROM interview_transcripts WHERE session_id = ? ORDER BY created_at ASC`,
    [session.id]
  );
  const scorecard = queryOne(
    `SELECT * FROM interview_scorecards WHERE session_id = ?`,
    [session.id]
  );

  let strengths = [];
  let weaknesses = [];
  if (scorecard) {
    try { strengths = JSON.parse(scorecard.strengths_json || '[]'); } catch {}
    try { weaknesses = JSON.parse(scorecard.weaknesses_json || '[]'); } catch {}
  }

  return sendJson(res, 200, {
    success: true,
    session: {
      ...session,
      questions,
      current_question: questions[session.current_question_idx] || null,
      transcripts,
      scorecard: scorecard
        ? {
            ...scorecard,
            strengths,
            weaknesses,
          }
        : null,
    },
  });
}

export async function handleRecordInterviewTurn(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
  const body = await parseJsonBody(req);
  const { session_id, candidate_answer, question_index = 0 } = body || {};

  if (!session_id || !candidate_answer) {
    return sendJson(res, 400, { error: 'session_id dan candidate_answer wajib diisi' });
  }

  const auth = authorizeInterviewCaller(req, res, session_id);
  if (!auth.ok) return;
  const session = auth.session;

  let questions = [];
  try { questions = JSON.parse(session.questions_json || '[]'); } catch {}

  // Record candidate answer
  const answerId = crypto.randomUUID();
  execute(
    `INSERT INTO interview_transcripts (id, session_id, speaker, message, question_index)
     VALUES (?, ?, 'candidate', ?, ?)`,
    [answerId, session.id, candidate_answer.trim(), question_index]
  );

  const nextIdx = question_index + 1;
  const isFinished = nextIdx >= questions.length;

  if (!isFinished) {
    const nextQ = questions[nextIdx];
    const nextQId = crypto.randomUUID();
    execute(
      `INSERT INTO interview_transcripts (id, session_id, speaker, message, question_index)
       VALUES (?, ?, 'ai', ?, ?)`,
      [nextQId, session.id, nextQ.question, nextIdx]
    );

    execute(`UPDATE interview_sessions SET current_question_idx = ? WHERE id = ?`, [nextIdx, session.id]);

    return sendJson(res, 200, {
      success: true,
      is_finished: false,
      next_question_idx: nextIdx,
      next_question: nextQ,
    });
  } else {
    // Saat finished, jangan set idx melebihi questions.length-1 agar tidak out-of-bounds
    const finalIdx = Math.max(0, questions.length - 1);
    execute(`UPDATE interview_sessions SET current_question_idx = ?, status = 'completed' WHERE id = ?`, [finalIdx, session.id]);
    return sendJson(res, 200, {
      success: true,
      is_finished: true,
      message: 'Seluruh pertanyaan telah dijawab.',
    });
  }
}

export async function handleEvaluateInterview(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
  const body = await parseJsonBody(req);
  const { session_id } = body || {};
  if (!session_id) return sendJson(res, 400, { error: 'session_id wajib diisi' });

  const auth = authorizeInterviewCaller(req, res, session_id);
  if (!auth.ok) return;
  const session = auth.session;

  // Return existing scorecard if session was already evaluated
  const existingScorecard = queryOne(`SELECT * FROM interview_scorecards WHERE session_id = ?`, [session.id]);
  if (existingScorecard && session.status === 'completed') {
    return sendJson(res, 200, {
      success: true,
      scorecard: {
        id: existingScorecard.id,
        session_id: existingScorecard.session_id,
        overall_score: existingScorecard.overall_score,
        technical_score: existingScorecard.technical_score,
        communication_score: existingScorecard.communication_score,
        problem_solving_score: existingScorecard.problem_solving_score,
        cultural_fit_score: existingScorecard.cultural_fit_score,
        strengths: (() => { try { return JSON.parse(existingScorecard.strengths_json || '[]'); } catch { return []; } })(),
        weaknesses: (() => { try { return JSON.parse(existingScorecard.weaknesses_json || '[]'); } catch { return []; } })(),
        recommendation: existingScorecard.recommendation,
        summary_feedback: existingScorecard.summary_feedback,
      },
    });
  }

  let questions = [];
  try { questions = JSON.parse(session.questions_json || '[]'); } catch {}
  const transcripts = queryAll(
    `SELECT * FROM interview_transcripts WHERE session_id = ? ORDER BY created_at ASC`,
    [session.id]
  );

  const evalResult = await evaluateInterviewTranscript({
    roleTitle: session.role_title,
    companyName: session.company_name,
    candidateName: session.candidate_name,
    questions,
    transcripts,
  });

  const scorecardId = crypto.randomUUID();
  execute(
    `INSERT OR REPLACE INTO interview_scorecards (
       id, session_id, overall_score, technical_score, communication_score,
       problem_solving_score, cultural_fit_score, strengths_json, weaknesses_json,
       recommendation, summary_feedback
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      scorecardId,
      session.id,
      evalResult.overall_score,
      evalResult.technical_score,
      evalResult.communication_score,
      evalResult.problem_solving_score,
      evalResult.cultural_fit_score,
      JSON.stringify(evalResult.strengths),
      JSON.stringify(evalResult.weaknesses),
      evalResult.recommendation,
      evalResult.summary_feedback,
    ]
  );

  execute(
    `UPDATE interview_sessions SET status = 'completed', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
    [session.id]
  );

  return sendJson(res, 200, {
    success: true,
    scorecard: {
      id: scorecardId,
      session_id: session.id,
      ...evalResult,
    },
  });
}

export async function handleListInterviewHistory(req, res) {
  const auth = authorizeInterviewCaller(req, res, null);
  if (!auth.ok) return;

  const url = new URL(req.url, 'http://localhost');
  const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get('limit') || '20', 10)));
  let seekerId = auth.adminCheck.ok ? url.searchParams.get('seeker_id') : auth.authUser.id;

  let rows;
  const selectCols = `
    s.*, 
    c.id as scorecard_id,
    c.overall_score, 
    c.technical_score, 
    c.communication_score, 
    c.problem_solving_score, 
    c.cultural_fit_score, 
    c.recommendation, 
    c.summary_feedback, 
    c.strengths_json, 
    c.weaknesses_json
  `;

  if (seekerId) {
    rows = queryAll(
      `SELECT ${selectCols}
       FROM interview_sessions s
       LEFT JOIN interview_scorecards c ON c.session_id = s.id
       WHERE s.seeker_id = ?
          OR s.seeker_id IN (SELECT id FROM seeker_profiles WHERE user_id = ?)
       ORDER BY s.created_at DESC LIMIT ?`,
      [seekerId, seekerId, limit]
    );
  } else {
    rows = queryAll(
      `SELECT ${selectCols}
       FROM interview_sessions s
       LEFT JOIN interview_scorecards c ON c.session_id = s.id
       ORDER BY s.created_at DESC LIMIT ?`,
      [limit]
    );
  }

  return sendJson(res, 200, {
    success: true,
    interviews: rows.map((r) => {
      let strengths = [];
      let weaknesses = [];
      try { strengths = JSON.parse(r.strengths_json || '[]'); } catch {}
      try { weaknesses = JSON.parse(r.weaknesses_json || '[]'); } catch {}
      let questions = [];
      try { questions = JSON.parse(r.questions_json || '[]'); } catch {}

      return {
        id: r.id,
        session_code: r.session_code,
        seeker_id: r.seeker_id,
        job_id: r.job_id,
        role_title: r.role_title,
        company_name: r.company_name,
        candidate_name: r.candidate_name,
        candidate_email: r.candidate_email,
        current_question_idx: r.current_question_idx,
        status: r.status,
        created_at: r.created_at,
        completed_at: r.completed_at,
        questions,
        scorecard: r.overall_score !== null && r.overall_score !== undefined
          ? {
              id: r.scorecard_id,
              session_id: r.id,
              overall_score: r.overall_score,
              technical_score: r.technical_score,
              communication_score: r.communication_score,
              problem_solving_score: r.problem_solving_score,
              cultural_fit_score: r.cultural_fit_score,
              recommendation: r.recommendation,
              summary_feedback: r.summary_feedback,
              strengths,
              weaknesses,
            }
          : null,
      };
    }),
  });
}

export async function handleInterviewVoiceTts(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
  const auth = authorizeInterviewCaller(req, res, null);
  if (!auth.ok) return;
  const body = await parseJsonBody(req);
  const { text, voice, persona = 'female' } = body || {};
  if (!text) return sendJson(res, 400, { error: 'Teks wajib diisi untuk sintesis suara' });

  try {
    const result = await synthesizeSpeechAudio({ text, voice, persona });
    return sendJson(res, 200, result);
  } catch (err) {
    return sendJson(res, 500, { error: err.message || 'Gagal mensintesis audio' });
  }
}

export async function handleInterviewVoiceStt(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
  const auth = authorizeInterviewCaller(req, res, null);
  if (!auth.ok) return;
  const body = await parseJsonBody(req);
  const { audio_base64, mime_type = 'audio/webm' } = body || {};
  if (!audio_base64) return sendJson(res, 400, { error: 'audio_base64 wajib diisi' });

  try {
    const cleanB64 = audio_base64.replace(/^data:[^;]+;base64,/, '');
    const buffer = Buffer.from(cleanB64, 'base64');
    const result = await transcribeAudioBuffer(buffer, mime_type);
    return sendJson(res, 200, result);
  } catch (err) {
    return sendJson(res, 500, { error: err.message || 'Gagal mentranskripsi audio' });
  }
}

export async function handleInterviewRtcOffer(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
  const body = await parseJsonBody(req);
  const { session_id, sdp } = body || {};
  const auth = authorizeInterviewCaller(req, res, session_id || null);
  if (!auth.ok) return;
  const result = await handleRtcSignalingOffer({ sessionId: session_id, sdpOffer: sdp });
  return sendJson(res, 200, result);
}

export async function handleInterviewRtcCandidate(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
  const body = await parseJsonBody(req);
  const { session_id, candidate } = body || {};
  const auth = authorizeInterviewCaller(req, res, session_id || null);
  if (!auth.ok) return;
  const result = handleRtcSignalingCandidate({ sessionId: session_id, candidate });
  return sendJson(res, 200, result);
}

export async function handleInterviewInterruptHandler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
  const body = await parseJsonBody(req);
  const { session_id } = body || {};
  const auth = authorizeInterviewCaller(req, res, session_id || null);
  if (!auth.ok) return;
  const result = handleInterviewInterrupt({ sessionId: session_id });
  return sendJson(res, 200, result);
}

export async function handleInterviewAiRespondTurn(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
  const body = await parseJsonBody(req);
  const { session_id, candidate_answer, question_index = 0, persona = 'female' } = body || {};

  if (!session_id || !candidate_answer) {
    return sendJson(res, 400, { error: 'session_id dan candidate_answer wajib diisi' });
  }

  const auth = authorizeInterviewCaller(req, res, session_id);
  if (!auth.ok) return;
  const session = auth.session;

  let questions = [];
  try { questions = JSON.parse(session.questions_json || '[]'); } catch {}

  // Record candidate answer transcript
  const answerId = crypto.randomUUID();
  execute(
    `INSERT INTO interview_transcripts (id, session_id, speaker, message, question_index)
     VALUES (?, ?, 'candidate', ?, ?)`,
    [answerId, session.id, candidate_answer.trim(), question_index]
  );

  const transcripts = queryAll(
    `SELECT * FROM interview_transcripts WHERE session_id = ? ORDER BY created_at ASC`,
    [session.id]
  );

  // Generate conversational AI response + transition to next question + pre-warm voice
  const turnResult = await generateAiTurnResponse({
    roleTitle: session.role_title,
    companyName: session.company_name,
    candidateName: session.candidate_name,
    questions,
    currentQuestionIdx: question_index,
    candidateAnswer: candidate_answer.trim(),
    transcripts,
    persona,
  });

  // Record AI response transcript
  const aiMessageId = crypto.randomUUID();
  execute(
    `INSERT INTO interview_transcripts (id, session_id, speaker, message, question_index)
     VALUES (?, ?, 'ai', ?, ?)`,
    [aiMessageId, session.id, turnResult.ai_response_text, turnResult.next_question_idx]
  );

  // Update session progress
  if (turnResult.is_finished) {
    execute(
      `UPDATE interview_sessions SET current_question_idx = ?, status = 'completed' WHERE id = ?`,
      [Math.max(0, questions.length - 1), session.id]
    );
  } else {
    execute(
      `UPDATE interview_sessions SET current_question_idx = ? WHERE id = ?`,
      [turnResult.next_question_idx, session.id]
    );
  }

  return sendJson(res, 200, {
    success: true,
    ...turnResult,
  });
}
