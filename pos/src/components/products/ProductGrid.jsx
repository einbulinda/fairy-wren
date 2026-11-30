import { useRef } from "react";
import { Package, AlertTriangle, Hash } from "lucide-react";
import { formatCurrency } from "@/utils/common";

const LONG_PRESS_MS = 450;

/**
 * @param {(product) => void} props.onProductClick     tap: add one
 * @param {(product) => void} [props.onProductQuantity] hold, right-click or the # button: quantity pad
 */
const ProductGrid = ({ products, onProductClick, onProductQuantity, disabled }) => {
  // Long press opens the quantity pad; the click that follows it is swallowed.
  const pressTimer = useRef(null);
  const longPressed = useRef(false);
  const startPress = (product) => {
    if (!onProductQuantity) return;
    longPressed.current = false;
    clearTimeout(pressTimer.current);
    pressTimer.current = setTimeout(() => {
      longPressed.current = true;
      onProductQuantity(product);
    }, LONG_PRESS_MS);
  };
  const cancelPress = () => clearTimeout(pressTimer.current);

  const getStockStatus = (product) => {
    const stock = product.current_stock;
    const isLow = product.reorder_level > 0 && stock > 0 && stock <= product.reorder_level;
    if (stock === 0)
      return {
        color: "text-red-500",
        bg: "bg-red-500/10",
        label: "Out of stock",
        icon: true,
      };
    if (isLow)
      return {
        color: "text-orange-500",
        bg: "bg-orange-500/10",
        label: `Low: ${stock}`,
        icon: true,
      };
    return {
      color: "text-green-500",
      bg: "bg-green-500/10",
      label: `Stock: ${stock}`,
      icon: false,
    };
  };

  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 sm:gap-4">
      {products.map((product) => {
        const stockStatus = getStockStatus(product);
        const isOutOfStock = product.current_stock === 0;

        return (
          <div key={product.id} className="relative">
          <button
            disabled={isOutOfStock || disabled}
            onClick={() => {
              if (longPressed.current) {
                longPressed.current = false;
                return;
              }
              onProductClick(product);
            }}
            onPointerDown={() => startPress(product)}
            onPointerUp={cancelPress}
            onPointerLeave={cancelPress}
            onPointerCancel={cancelPress}
            onContextMenu={(e) => {
              if (!onProductQuantity) return;
              e.preventDefault();
              cancelPress();
              if (!longPressed.current) onProductQuantity(product);
            }}
            title={onProductQuantity ? "Tap to add one · hold or right-click for quantity" : undefined}
            className={`relative w-full h-full select-none bg-gray-900/40 backdrop-blur-md border rounded-xl p-4 transition-all touch-manipulation min-h-[140px] ${
              isOutOfStock
                ? "border-red-500/20 opacity-60 cursor-not-allowed"
                : "border-purple-500/20 hover:border-purple-500/50 hover:shadow-lg hover:shadow-purple-500/10 active:scale-[0.98] active:border-purple-500/70"
            } ${disabled && !isOutOfStock ? "opacity-70 cursor-not-allowed" : ""} ${!isOutOfStock && !disabled ? "cursor-pointer" : ""}`}
          >
            {/* Out of stock overlay */}
            {isOutOfStock && (
              <div className="absolute inset-0 bg-gray-900/60 backdrop-blur-sm rounded-xl flex items-center justify-center z-10 pointer-events-none">
                <div className="text-center">
                  <Package className="mx-auto mb-2 text-red-400" size={28} />
                  <p className="text-sm font-semibold text-red-400">
                    Out of Stock
                  </p>
                </div>
              </div>
            )}

            <div className="text-left h-full flex flex-col">
              {/* Product name - shows full name on multiple lines */}
              <h3 className={`font-semibold text-white text-sm leading-tight line-clamp-2 mb-1 min-h-10 ${onProductQuantity && !isOutOfStock && !disabled ? "pr-8" : ""}`}>
                {product.name}
              </h3>

              <p className="text-xs text-gray-400 mb-2">{product.unit}</p>

              {/* Price */}
              <p className="text-xl font-bold bg-linear-to-r from-purple-400 to-pink-400 bg-clip-text text-transparent mb-auto">
                {formatCurrency(product.price)}
              </p>

              {/* Stock indicator with color coding */}
              <div
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md ${stockStatus.bg} mt-3`}
              >
                {stockStatus.icon && (
                  <AlertTriangle size={14} className={stockStatus.color} />
                )}
                <p className={`text-xs font-semibold ${stockStatus.color}`}>
                  {stockStatus.label}
                </p>
              </div>
            </div>
          </button>
          {onProductQuantity && !isOutOfStock && !disabled && (
            <button
              onClick={() => onProductQuantity(product)}
              className="absolute top-2 right-2 z-10 w-8 h-8 rounded-lg bg-gray-800/90 border border-purple-500/30 text-purple-300 hover:text-white hover:bg-purple-600 flex items-center justify-center transition-colors"
              aria-label={`Quantity for ${product.name}`}
              title="Quantity"
            >
              <Hash size={15} />
            </button>
          )}
          </div>
        );
      })}

      {products.length === 0 && (
        <div className="col-span-1 sm:col-span-2 md:col-span-3 lg:col-span-4 text-center py-12 sm:py-16">
          <div className="relative w-full max-w-md mx-auto h-[140px] rounded-[20px] overflow-hidden border border-white/10 bg-slate-900/40 backdrop-blur-xl shadow-2xl">
            <div className="absolute top-[-20%] right-[-10%] w-32 h-32 bg-blue-600/10 rounded-full blur-2xl"></div>
            <div className="absolute bottom-[-20%] left-[-10%] w-32 h-32 bg-cyan-900/20 rounded-full blur-2xl"></div>
            <div className="relative h-full w-full flex items-center justify-center z-10">
              <div className="text-center">
                <Package size={40} className="mx-auto mb-3 text-gray-500" />
                <p className="text-white/70 text-base sm:text-lg font-medium">
                  No products found
                </p>
                <p className="text-white/40 text-sm mt-1">
                  Try selecting a different category
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ProductGrid;
