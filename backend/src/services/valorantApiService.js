const axios = require('axios');

const BASE_URL = 'https://api.henrikdev.xyz';

const { globalTokenBucket } = require('./ingestionQueue');

const getHeaders = () => {
  const headers = {};
  if (process.env.HENRIK_API_KEY) {
    headers['Authorization'] = process.env.HENRIK_API_KEY;
  }
  return headers;
};

// Every Henrik response (also 429s) tells the shared bucket how much of the minute is left
async function henrikGet(url, timeout) {
  try {
    const response = await axios.get(url, { headers: getHeaders(), timeout });
    globalTokenBucket.observe(response.headers);
    return response;
  } catch (error) {
    if (error.response) globalTokenBucket.observe(error.response.headers);
    throw error;
  }
}

exports.fetchPlayerMmr = async (region, name, tag) => {
  try {
    const response = await henrikGet(`${BASE_URL}/valorant/v1/mmr/${encodeURIComponent(region)}/${encodeURIComponent(name)}/${encodeURIComponent(tag)}`, 15000);
    return response.data;
  } catch (error) {
    console.error(`Error fetching MMR for ${name}#${tag}:`, error.message);
    throw error;
  }
};

exports.fetchPlayerMatchesV4 = async (region, name, tag, start = 0, size = 10, platform = 'pc', mode = null) => {
  try {
    const url = `${BASE_URL}/valorant/v4/matches/${encodeURIComponent(region)}/${platform}/${encodeURIComponent(name)}/${encodeURIComponent(tag)}?size=${size}&start=${start}${mode ? `&mode=${encodeURIComponent(mode)}` : ''}`;
    const response = await henrikGet(url, 20000);
    return response.data;
  } catch (error) {
    console.error(`Error fetching v4 matches for ${name}#${tag} (start: ${start}):`, error.message);
    throw error;
  }
};

exports.fetchPlayerMatchesByPuuidV4 = async (region, puuid, start = 0, size = 10, platform = 'pc', mode = null) => {
  try {
    const url = `${BASE_URL}/valorant/v4/by-puuid/matches/${encodeURIComponent(region)}/${platform}/${encodeURIComponent(puuid)}?size=${size}&start=${start}${mode ? `&mode=${encodeURIComponent(mode)}` : ''}`;
    const response = await henrikGet(url, 20000);
    return response.data;
  } catch (error) {
    console.error(`Error fetching v4 matches by puuid for ${puuid} (start: ${start}):`, error.message);
    throw error;
  }
};

// Backwards compatibility alias
exports.fetchPlayerMatches = async (region, name, tag, size = 10) => {
  return exports.fetchPlayerMatchesV4(region, name, tag, 0, size);
};
