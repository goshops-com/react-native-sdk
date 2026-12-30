import axios from "axios";
import AsyncStorage from "@react-native-async-storage/async-storage";
import "react-native-get-random-values";
import { v4 as uuidv4 } from "uuid";
import { GPTOKEN_KEY, GS_VUID_KEY, PROJECT_KEY } from "./utils/constants";

class ApiService {
  constructor() {
    this.axiosInstance = null;
    this.refreshing = null; // /channel/init in flight, shared by every caller
    this.renewing = null; // refresh + re-login in flight, shared by every 401
    this.renewedToken = null; // token left by the last complete renewal
  }

  async init(clientId, clientSecret) {
    const lastInitTime = await AsyncStorage.getItem("lastInitTime");
    const currentTime = new Date().getTime();
    const expirationTime = 24 * 60 * 60 * 1000; // 24 hours

    const [region, secondPart] = clientId.split("-");
    let baseURL;

    if (region === "BR") {
      baseURL = "https://discover.gopersonal.ai";
    } else {
      baseURL = "https://go-discover-dev.goshops.ai";
    }

    this.axiosInstance = axios.create({ baseURL });

    this.axiosInstance.interceptors.request.use(
      async (config) => {
        const isPublicCachedContent =
          config.url && config.url.includes("public/cached-content");

        if (!isPublicCachedContent) {
          const token = await AsyncStorage.getItem(GPTOKEN_KEY);
          if (token) {
            config.headers.Authorization = `Bearer ${token}`;
          }
          config.gpSentToken = token;
        }

        return config;
      },
      (error) => Promise.reject(error)
    );

    this.axiosInstance.interceptors.response.use(
      (response) => response,
      async (error) => {
        const { config, response } = error;

        // One retry per request, and never for the calls that renew the session:
        // renewing because a renewal got a 401 would loop forever.
        if (
          response &&
          response.status === 401 &&
          config &&
          !config.gpSkipRenewal &&
          !config.gpRetried
        ) {
          const token = await AsyncStorage.getItem(GPTOKEN_KEY);
          const alreadyRenewed =
            !this.renewing &&
            token &&
            token === this.renewedToken &&
            token !== config.gpSentToken;

          if (!alreadyRenewed) {
            await this.renewSession(secondPart, clientSecret);
          }

          return this.axiosInstance({ ...config, gpRetried: true });
        }

        return Promise.reject(error);
      }
    );

    if (lastInitTime && currentTime - lastInitTime < expirationTime) {
      return;
    }

    try {
      const { token, project } = await this.refreshToken(
        secondPart,
        clientSecret
      );

      await AsyncStorage.setItem("lastInitTime", currentTime.toString());
      return { token, project };
    } catch (error) {
      console.error("Failed to initialize API service:", error);
      throw new Error("Failed to initialize API service");
    }
  }

  // New token plus re-login of the known customer. Requests that fail together wait for the same renewal.
  renewSession(clientId, clientSecret) {
    if (!this.renewing) {
      this.renewing = this.requestSession(clientId, clientSecret).finally(() => {
        this.renewing = null;
      });
    }
    return this.renewing;
  }

  async requestSession(clientId, clientSecret) {
    const { token } = await this.refreshToken(clientId, clientSecret);
    const customerId = await AsyncStorage.getItem(GS_VUID_KEY);

    if (customerId && !customerId.includes("gsVUUID")) {
      try {
        await this.post("/channel/login", { customerId }, { gpSkipRenewal: true });
      } catch (loginError) {
        console.error("Re-login failed:", loginError);
        throw loginError;
      }
    }

    this.renewedToken = token;
  }

  refreshToken(clientId, clientSecret) {
    if (!this.refreshing) {
      this.refreshing = this.requestToken(clientId, clientSecret).finally(() => {
        this.refreshing = null;
      });
    }
    return this.refreshing;
  }

  async requestToken(clientId, clientSecret) {
    try {
      const gsVUID = await AsyncStorage.getItem(GS_VUID_KEY);
      if (!gsVUID) {
        const newGsVUID = uuidv4();
        const gsVUID = `_gsVUUID_${newGsVUID}_${new Date().getTime()}`;
        await AsyncStorage.setItem(GS_VUID_KEY, gsVUID);
      }

      const response = await this.axiosInstance.post(
        "/channel/init",
        { clientId, clientSecret, gsVUID },
        { gpSkipRenewal: true }
      );
      const { token, project } = response.data;
      await AsyncStorage.setItem(GPTOKEN_KEY, token);
      await AsyncStorage.setItem(PROJECT_KEY, project);
      return { token, project };
    } catch (error) {
      console.error("Failed to refresh token:", error);
      throw error;
    }
  }

  async get(url, config = {}) {
    return this.axiosInstance.get(url, config);
  }

  async post(url, data = {}, config = {}) {
    return this.axiosInstance.post(url, data, config);
  }

  async put(url, data = {}, config = {}) {
    return this.axiosInstance.put(url, data, config);
  }

  async patch(url, data = {}, config = {}) {
    return this.axiosInstance.patch(url, data, config);
  }

  async delete(url, config = {}) {
    return this.axiosInstance.delete(url, config);
  }
}

export default new ApiService();
