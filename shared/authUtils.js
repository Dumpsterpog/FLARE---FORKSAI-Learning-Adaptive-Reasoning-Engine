import { getAuth } from "firebase/auth";
import { app } from "../../lib/firebase";

/**
 * Get the current user's authentication token
 * Centralized auth token fetching to avoid duplication
 * @returns {Promise<string|null>} The ID token or null if not authenticated
 */
export const getAuthToken = async () => {
  try {
    const currentUser = getAuth(app).currentUser;
    if (!currentUser) return null;
    try {
      return await currentUser.getIdToken();
    } catch (err) {
      // Offline (the app keeps answers on the phone, src/native/offline):
      // the last token, which an answer from the phone does not check.
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        return currentUser.stsTokenManager?.accessToken || currentUser.accessToken || null;
      }
      throw err;
    }
  } catch (error) {
    console.error("Error fetching auth token:", error);
    return null;
  }
};

/**
 * Fetch with authentication header already included
 * @param {string} url - URL to fetch from
 * @param {Object} options - Fetch options
 * @returns {Promise<Response>} Fetch response
 */
export const fetchWithAuth = async (url, options = {}) => {
  const token = await getAuthToken();
  if (!token) {
    throw new Error("Not authenticated");
  }
  
  return fetch(url, {
    ...options,
    headers: {
      ...options.headers,
      Authorization: `Bearer ${token}`,
    },
  });
};

/**
 * Check if user is authenticated
 * @returns {Promise<boolean>} True if user is authenticated
 */
export const isAuthenticated = async () => {
  const token = await getAuthToken();
  return token !== null;
};
