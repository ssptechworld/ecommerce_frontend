export type ProductAvailabilityStatus = "available" | "sold";

export const getProductStatus = (product: {
  status?: string | null;
  enabled?: boolean;
  stock?: number;
}): ProductAvailabilityStatus => {
  if (product.status === "sold") return "sold";
  if (product.status === "available") return "available";
  if (product.enabled === false) return "sold";
  if (typeof product.stock === "number" && product.stock <= 0) return "sold";
  return "available";
};

export const isProductSold = (product: {
  status?: string | null;
  enabled?: boolean;
  stock?: number;
}): boolean => getProductStatus(product) === "sold";
