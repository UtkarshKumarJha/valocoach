const express = require('express');
const router = express.Router();
const coachingService = require('../services/coachingService');

// GET /api/coaching/:region/:name/:tag?map=ascent&role=Duelist
router.get('/:region/:name/:tag', async (req, res) => {
  const { region, name, tag } = req.params;
  const { map, role } = req.query;
  
  if (!region || !name || !tag) {
    return res.status(400).json({ error: 'Missing required parameters: region, name, or tag.' });
  }

  try {
    const result = await coachingService.generateCoachingDebrief(
      region, 
      name, 
      tag, 
      map || null, 
      role || null
    );
    res.json(coachingService.toClient(result));
  } catch (error) {
    // First visit: history is being synced in the background; client polls /api/ingest/progress/:riotId
    if (error.code === 'SYNC_IN_PROGRESS') {
      return res.status(202).json({ status: 'syncing', progress: error.progress });
    }
    if (error.code === 'NO_SUPPORTED_MATCHES') {
      return res.status(404).json({ error: 'No competitive, unrated or premier matches in your recent history yet. Play a few and search again.' });
    }
    console.error("Coaching debrief error:", error.message);
    // Generic 503 Service Unavailable (Requirement 8: Never leak Atlas whitelist or DB internals)
    res.status(503).json({ error: "Service temporarily unavailable. Please try again shortly." });
  }
});

// GET /api/coaching/:region/:name/:tag/debrief - the AI-written summary, fetched after the report is on screen
router.get('/:region/:name/:tag/debrief', async (req, res) => {
  const { region, name, tag } = req.params;
  try {
    res.json(await coachingService.getAiDebrief(region, name, tag));
  } catch (error) {
    if (error.code === 'SYNC_IN_PROGRESS') return res.status(202).json({ status: 'syncing' });
    console.error('AI debrief error:', error.message);
    res.status(503).json({ error: 'Service temporarily unavailable. Please try again shortly.' });
  }
});

// POST /api/coaching/chat - { region, riotId: "name#tag", messages }; the report context is read server-side
router.post('/chat', async (req, res) => {
  const { region, riotId, messages } = req.body || {};
  const valid = Array.isArray(messages) && messages.length > 0 && messages.length <= 40 &&
    messages.every(m => (m?.role === 'user' || m?.role === 'coach') && typeof m.content === 'string' && m.content.length <= 2000);
  if (!valid || typeof region !== 'string' || !/^[^#]+#[^#]+$/.test(riotId || '')) {
    return res.status(400).json({ error: 'Send region, riotId (name#tag) and up to 40 messages.' });
  }

  try {
    const result = await coachingService.chatWithCoach({ region, riotId, messages: messages.slice(-12) });
    res.json(result);
  } catch (error) {
    console.error("Coach chat error:", error.message);
    // Generic 503 Service Unavailable
    res.status(503).json({ error: "Service temporarily unavailable. Please try again shortly." });
  }
});

module.exports = router;
