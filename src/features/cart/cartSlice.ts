// --- Libraries
import { createAsyncThunk, createSlice, isAnyOf, type PayloadAction } from "@reduxjs/toolkit";
import axios from "axios";

// --- Utils
import api from "@utils/api";
import { getStoredAuthUser } from "@utils/authSession";

// --- Types
import type { CartType } from "@/types/types";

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
export const getCartKey = (userId?: string) => (userId ? `cart_${userId}` : "cart_guest");

export const loadCartFromStorage = (key: string): CartType[] => {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

export const saveCartToStorage = (cartItems: CartType[], userId?: string): void => {
  try {
    window.localStorage.setItem(getCartKey(userId), JSON.stringify(cartItems));
  } catch {
    // Ignore storage quota errors
  }
};

const initialAuthUser = getStoredAuthUser();
const initialCart: CartType[] = loadCartFromStorage(getCartKey(initialAuthUser?._id));

let cartRouteUnavailable = false;

const mergeLocalCartItems = (base: CartType[], incoming: CartType[]): CartType[] => {
  const merged = [...base];
  for (const item of incoming) {
    const existingIndex = merged.findIndex((entry) => entry.productId === item.productId);
    if (existingIndex >= 0) {
      merged[existingIndex] = {
        ...merged[existingIndex]!,
        count: Math.min(100, merged[existingIndex]!.count + item.count),
      };
    } else {
      merged.push(item);
    }
  }
  return merged;
};

// --- CartState (Types)
export type CartState = {
  cart: CartType[];
  loading: boolean;
  error: string;
};

// --- initialState
const initialState: CartState = {
  cart: initialCart,
  loading: false,
  error: "",
};

// --- Async Thunks for DB persistence

/** Fetch cart from DB on login / page refresh */
export const fetchCartFromDB = createAsyncThunk<CartType[], void, { rejectValue: string }>(
  "cart/fetchCartFromDB",
  async (_, { rejectWithValue }) => {
    const userId = getStoredAuthUser()?._id;
    if (cartRouteUnavailable) {
      return loadCartFromStorage(getCartKey(userId));
    }

    try {
      const response = await api.get<CartType[]>("/cart");
      const items = Array.isArray(response.data) ? response.data : [];
      saveCartToStorage(items, userId);
      return items;
    } catch (error) {
      if (isRouteNotFoundError(error)) {
        cartRouteUnavailable = true;
        return loadCartFromStorage(getCartKey(userId));
      }
      return rejectWithValue(errorMsg(error));
    }
  },
);

/** Add or update item in DB */
export const syncAddToCartDB = createAsyncThunk<CartType[], CartType, { rejectValue: string }>(
  "cart/syncAddToCartDB",
  async (item, { rejectWithValue }) => {
    const userId = getStoredAuthUser()?._id;
    if (cartRouteUnavailable) {
      const cached = loadCartFromStorage(getCartKey(userId));
      return mergeLocalCartItems(cached, [item]);
    }

    try {
      const payload = {
        productId: item.productId,
        title: item.title,
        image: item.image,
        price: item.price,
        count: item.count,
        category: item.category,
        ...(typeof item.stock === "number" ? { stock: item.stock } : {}),
      };
      const response = await api.post<CartType[] | CartType>("/cart", payload);
      const items = Array.isArray(response.data) ? response.data : [response.data];
      saveCartToStorage(items, userId);
      return items;
    } catch (error) {
      if (isRouteNotFoundError(error)) {
        cartRouteUnavailable = true;
        return loadCartFromStorage(getCartKey(userId));
      }
      return rejectWithValue(errorMsg(error));
    }
  },
);

/** Update item count in DB */
export const syncUpdateCountDB = createAsyncThunk<
  { productId: string; count: number },
  { productId: string; count: number },
  { rejectValue: string }
>("cart/syncUpdateCountDB", async ({ productId, count }, { rejectWithValue }) => {
  if (cartRouteUnavailable) {
    return { productId, count };
  }

  try {
    await api.patch(`/cart/${productId}`, { count });
    return { productId, count };
  } catch (error) {
    if (isRouteNotFoundError(error)) {
      cartRouteUnavailable = true;
      return { productId, count };
    }
    return rejectWithValue(errorMsg(error));
  }
});

/** Remove item from DB */
export const syncRemoveFromCartDB = createAsyncThunk<string, string, { rejectValue: string }>(
  "cart/syncRemoveFromCartDB",
  async (productId, { rejectWithValue }) => {
    if (cartRouteUnavailable) {
      return productId;
    }

    try {
      await api.delete(`/cart/${productId}`);
      return productId;
    } catch (error) {
      if (isRouteNotFoundError(error)) {
        cartRouteUnavailable = true;
        return productId;
      }
      return rejectWithValue(errorMsg(error));
    }
  },
);

/** Clear all cart items in DB */
export const syncClearCartDB = createAsyncThunk<void, void, { rejectValue: string }>(
  "cart/syncClearCartDB",
  async (_, { rejectWithValue }) => {
    if (cartRouteUnavailable) {
      return;
    }

    try {
      await api.delete("/cart");
    } catch (error) {
      if (isRouteNotFoundError(error)) {
        cartRouteUnavailable = true;
        return;
      }
      return rejectWithValue(errorMsg(error));
    }
  },
);

/** Merge guest cart items into DB on login */
export const mergeGuestCartDB = createAsyncThunk<CartType[], CartType[], { rejectValue: string }>(
  "cart/mergeGuestCartDB",
  async (guestItems, { rejectWithValue }) => {
    const userId = getStoredAuthUser()?._id;
    const validGuestItems = guestItems.filter(
      (item) => isValidObjectId(item.productId) && Number.isInteger(item.count) && item.count >= 1,
    );

    if (cartRouteUnavailable) {
      const merged = mergeLocalCartItems(loadCartFromStorage(getCartKey(userId)), validGuestItems);
      saveCartToStorage(merged, userId);
      return merged;
    }

    if (validGuestItems.length === 0) {
      try {
        const response = await api.get<CartType[]>("/cart");
        const items = Array.isArray(response.data) ? response.data : [];
        saveCartToStorage(items, userId);
        return items;
      } catch (error) {
        if (isRouteNotFoundError(error)) {
          cartRouteUnavailable = true;
          return loadCartFromStorage(getCartKey(userId));
        }
        return rejectWithValue(errorMsg(error));
      }
    }

    try {
      const response = await api.post<CartType[]>("/cart/merge", validGuestItems);
      const items = Array.isArray(response.data) ? response.data : [];
      saveCartToStorage(items, userId);
      return items;
    } catch (error) {
      if (isRouteNotFoundError(error)) {
        cartRouteUnavailable = true;
        const merged = mergeLocalCartItems(loadCartFromStorage(getCartKey(userId)), validGuestItems);
        saveCartToStorage(merged, userId);
        return merged;
      }
      return rejectWithValue(errorMsg(error));
    }
  },
);

const cartSlice = createSlice({
  name: "cart",
  initialState,
  reducers: {
    setCartState: (state, action: PayloadAction<CartType[]>) => {
      state.cart = action.payload;
    },
    addToCart: (state, action: PayloadAction<CartType>) => {
      const product = state.cart.find((item) => item.productId === action.payload.productId);
      if (product) {
        product.count += action.payload.count;
      } else {
        state.cart.push(action.payload);
      }
    },
    increaseQuantity: (state, action: PayloadAction<string>) => {
      const product = state.cart.find((item) => item.productId === action.payload);
      if (product && product.count < 100) product.count++;
    },
    decreaseQuantity: (state, action: PayloadAction<string>) => {
      const product = state.cart.find((item) => item.productId === action.payload);
      if (product && product.count > 1) product.count--;
    },
    removeFromCart: (state, action: PayloadAction<string>) => {
      state.cart = state.cart.filter((item) => item.productId !== action.payload);
    },
    clearCart: (state) => {
      state.cart = [];
    },
    loadUserCart: (state, action: PayloadAction<string>) => {
      const key = getCartKey(action.payload);
      state.cart = loadCartFromStorage(key);
    },
  },
  extraReducers: (builder) => {
    builder.addCase(fetchCartFromDB.fulfilled, (state, action) => {
      state.loading = false;
      state.error = "";
      state.cart = action.payload;
    });
    builder.addCase(syncAddToCartDB.fulfilled, (state, action) => {
      state.loading = false;
      state.error = "";
      state.cart = action.payload;
    });
    builder.addCase(mergeGuestCartDB.fulfilled, (state, action) => {
      state.loading = false;
      state.error = "";
      state.cart = action.payload;
    });
    builder.addMatcher(
      isAnyOf(fetchCartFromDB.pending, mergeGuestCartDB.pending),
      (state) => {
        state.loading = true;
        state.error = "";
      },
    );
    builder.addMatcher(
      isAnyOf(
        fetchCartFromDB.rejected,
        syncAddToCartDB.rejected,
        syncUpdateCountDB.rejected,
        syncRemoveFromCartDB.rejected,
        syncClearCartDB.rejected,
        mergeGuestCartDB.rejected,
      ),
      (state, action) => {
        state.loading = false;
        state.error = action.payload || "Unable to sync cart with server";
      },
    );
  },
});

// --- actions
export const {
  setCartState,
  addToCart,
  increaseQuantity,
  decreaseQuantity,
  removeFromCart,
  clearCart,
  loadUserCart,
} = cartSlice.actions;

export default cartSlice.reducer;
