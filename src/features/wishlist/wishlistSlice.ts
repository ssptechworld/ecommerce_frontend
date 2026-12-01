// --- Libraries
import { createAsyncThunk, createSlice, isAnyOf, type PayloadAction } from "@reduxjs/toolkit";
import axios from "axios";

// --- Utils
import api from "@utils/api";
import { getStoredAuthUser } from "@utils/authSession";

// --- Types
import type { ProductType } from "@/types/types";

// --- Error Message
const errorMsg = (error: unknown) => {
  if (axios.isAxiosError(error)) {
    return error.response?.data?.message || error.message || "Server Error";
  }
  return error instanceof Error ? error.message : "Something went wrong!";
};

const isRouteNotFoundError = (error: unknown): boolean => {
  if (!axios.isAxiosError(error) || error.response?.status !== 404) return false;
  const msg = String(error.response?.data?.message || "");
  return !msg || /not found|cannot /i.test(msg);
};

const isValidObjectId = (id?: string): boolean => Boolean(id && /^[a-f\d]{24}$/i.test(id.trim()));

// --- Per-user localStorage helpers
export const getWishlistKey = (userId?: string) => (userId ? `wishlist_${userId}` : "wishlist_guest");

export const loadWishlistFromStorage = (key: string): ProductType[] => {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

export const saveWishlistToStorage = (items: ProductType[], userId?: string): void => {
  try {
    window.localStorage.setItem(getWishlistKey(userId), JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
};

const initialAuthUser = getStoredAuthUser();
const savedItems: ProductType[] = loadWishlistFromStorage(getWishlistKey(initialAuthUser?._id));

let wishlistRouteUnavailable = false;

const mergeLocalWishlistItems = (base: ProductType[], incoming: ProductType[]): ProductType[] => {
  const merged = [...base];
  for (const item of incoming) {
    if (!merged.some((existing) => existing._id === item._id)) {
      merged.push(item);
    }
  }
  return merged;
};

// --- WishlistState (Types)
export type WishlistState = {
  items: ProductType[];
  loading: boolean;
  error: string;
};

// --- initialState
const initialState: WishlistState = {
  items: savedItems,
  loading: false,
  error: "",
};

// --- Async Thunks for DB persistence

type WishlistApiItem = {
  _id?: string;
  productId?: string;
  title: string;
  image?: string;
  price: number;
  priceAfterDiscount?: number;
  category?: ProductType["category"] | "";
  rating?: number;
  reviewsCount?: number;
};

const normalizeWishlistItem = (item: WishlistApiItem): ProductType => ({
  _id: item.productId || item._id || "",
  title: item.title,
  images: [{ url: item.image || "", publicId: "" }],
  price: item.price,
  priceAfterDiscount: item.priceAfterDiscount ?? item.price,
  category: (item.category || "electronics") as ProductType["category"],
  rating: item.rating || 0,
  reviewsCount: item.reviewsCount || 0,
  discount: 0,
  description: "",
  createdAt: "",
  updatedAt: "",
});

const serializeWishlistItem = (product: ProductType) => ({
  productId: product._id,
  title: product.title,
  image: product.images[0]?.url || "",
  price: product.price,
  priceAfterDiscount: product.priceAfterDiscount,
  category: product.category,
  rating: product.rating,
  reviewsCount: product.reviewsCount,
});

/** Fetch wishlist from DB on login / page refresh */
export const fetchWishlistFromDB = createAsyncThunk<ProductType[], void, { rejectValue: string }>(
  "wishlist/fetchWishlistFromDB",
  async (_, { rejectWithValue }) => {
    const userId = getStoredAuthUser()?._id;
    if (wishlistRouteUnavailable) {
      return loadWishlistFromStorage(getWishlistKey(userId));
    }

    try {
      const response = await api.get<WishlistApiItem[]>("/wishlist");
      const normalized = Array.isArray(response.data) ? response.data.map(normalizeWishlistItem) : [];
      saveWishlistToStorage(normalized, userId);
      return normalized;
    } catch (error) {
      if (isRouteNotFoundError(error)) {
        wishlistRouteUnavailable = true;
        return loadWishlistFromStorage(getWishlistKey(userId));
      }
      return rejectWithValue(errorMsg(error));
    }
  },
);

/** Add item to wishlist in DB */
export const syncAddToWishlistDB = createAsyncThunk<ProductType[], ProductType, { rejectValue: string }>(
  "wishlist/syncAddToWishlistDB",
  async (product, { rejectWithValue }) => {
    const userId = getStoredAuthUser()?._id;
    if (wishlistRouteUnavailable) {
      return mergeLocalWishlistItems(loadWishlistFromStorage(getWishlistKey(userId)), [product]);
    }

    try {
      const response = await api.post<WishlistApiItem[]>("/wishlist", serializeWishlistItem(product));
      const normalized = Array.isArray(response.data) ? response.data.map(normalizeWishlistItem) : [product];
      saveWishlistToStorage(normalized, userId);
      return normalized;
    } catch (error) {
      if (isRouteNotFoundError(error)) {
        wishlistRouteUnavailable = true;
        return loadWishlistFromStorage(getWishlistKey(userId));
      }
      return rejectWithValue(errorMsg(error));
    }
  },
);

/** Remove item from wishlist in DB */
export const syncRemoveFromWishlistDB = createAsyncThunk<string, string, { rejectValue: string }>(
  "wishlist/syncRemoveFromWishlistDB",
  async (productId, { rejectWithValue }) => {
    if (wishlistRouteUnavailable) {
      return productId;
    }

    try {
      await api.delete(`/wishlist/${productId}`);
      return productId;
    } catch (error) {
      if (isRouteNotFoundError(error)) {
        wishlistRouteUnavailable = true;
        return productId;
      }
      return rejectWithValue(errorMsg(error));
    }
  },
);

/** Merge guest wishlist items into DB on login */
export const mergeGuestWishlistDB = createAsyncThunk<ProductType[], ProductType[], { rejectValue: string }>(
  "wishlist/mergeGuestWishlistDB",
  async (guestItems, { rejectWithValue }) => {
    const userId = getStoredAuthUser()?._id;
    const validGuestItems = guestItems.filter((item) => isValidObjectId(item._id));

    if (wishlistRouteUnavailable) {
      const merged = mergeLocalWishlistItems(loadWishlistFromStorage(getWishlistKey(userId)), validGuestItems);
      saveWishlistToStorage(merged, userId);
      return merged;
    }

    if (validGuestItems.length === 0) {
      try {
        const response = await api.get<WishlistApiItem[]>("/wishlist");
        const normalized = Array.isArray(response.data) ? response.data.map(normalizeWishlistItem) : [];
        saveWishlistToStorage(normalized, userId);
        return normalized;
      } catch (error) {
        if (isRouteNotFoundError(error)) {
          wishlistRouteUnavailable = true;
          return loadWishlistFromStorage(getWishlistKey(userId));
        }
        return rejectWithValue(errorMsg(error));
      }
    }

    try {
      const payload = validGuestItems.map(serializeWishlistItem);
      const response = await api.post<WishlistApiItem[]>("/wishlist/merge", payload);
      const normalized = Array.isArray(response.data) ? response.data.map(normalizeWishlistItem) : [];
      saveWishlistToStorage(normalized, userId);
      return normalized;
    } catch (error) {
      if (isRouteNotFoundError(error)) {
        wishlistRouteUnavailable = true;
        const merged = mergeLocalWishlistItems(loadWishlistFromStorage(getWishlistKey(userId)), validGuestItems);
        saveWishlistToStorage(merged, userId);
        return merged;
      }
      return rejectWithValue(errorMsg(error));
    }
  },
);

const wishlistSlice = createSlice({
  name: "wishlist",
  initialState,
  reducers: {
    setWishlistState: (state, action: PayloadAction<ProductType[]>) => {
      state.items = action.payload;
    },
    addToWishlist: (state, action: PayloadAction<ProductType>) => {
      const exists = state.items.find((item) => item._id === action.payload._id);
      if (!exists) {
        state.items.push(action.payload);
      }
    },
    removeFromWishlist: (state, action: PayloadAction<string>) => {
      state.items = state.items.filter((item) => item._id !== action.payload);
    },
    clearWishlist: (state) => {
      state.items = [];
    },
    loadUserWishlist: (state, action: PayloadAction<string>) => {
      const key = getWishlistKey(action.payload);
      state.items = loadWishlistFromStorage(key);
    },
  },
  extraReducers: (builder) => {
    builder.addCase(fetchWishlistFromDB.fulfilled, (state, action) => {
      state.loading = false;
      state.error = "";
      state.items = action.payload;
    });
    builder.addCase(syncAddToWishlistDB.fulfilled, (state, action) => {
      state.loading = false;
      state.error = "";
      state.items = action.payload;
    });
    builder.addCase(mergeGuestWishlistDB.fulfilled, (state, action) => {
      state.loading = false;
      state.error = "";
      state.items = action.payload;
    });
    builder.addMatcher(
      isAnyOf(fetchWishlistFromDB.pending, mergeGuestWishlistDB.pending),
      (state) => {
        state.loading = true;
        state.error = "";
      },
    );
    builder.addMatcher(
      isAnyOf(
        fetchWishlistFromDB.rejected,
        syncAddToWishlistDB.rejected,
        syncRemoveFromWishlistDB.rejected,
        mergeGuestWishlistDB.rejected,
      ),
      (state, action) => {
        state.loading = false;
        state.error = action.payload || "Unable to sync wishlist with server";
      },
    );
  },
});

// --- actions
export const {
  setWishlistState,
  addToWishlist,
  removeFromWishlist,
  clearWishlist,
  loadUserWishlist,
} = wishlistSlice.actions;

export default wishlistSlice.reducer;
