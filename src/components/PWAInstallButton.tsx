import React, { useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { soundEngine } from '../utils/soundEngine';

interface PWAInstallButtonProps {
  isInstallable: boolean;
  isInstalled: boolean;
  isIOS: boolean;
  onInstall: () => Promise<boolean>;
  variant?: 'toolbar' | 'card';
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  isInstallable,
  isInstalled,
  isIOS,
  onInstall,
  variant = 'toolbar',
}) => {
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    if (variant === 'card') {
      return (
        <span className="px-3.5 py-2 rounded-md bg-emerald-950/60 border border-emerald-500/40 text-emerald-300 text-xs font-semibold whitespace-nowrap">
          App Web Instalada
        </span>
      );
    }
    return null;
  }

  const handleClick = async () => {
    soundEngine.click();
    if (isInstallable) {
      const accepted = await onInstall();
      if (accepted) return;
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        className={
          variant === 'card'
            ? 'px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold inline-flex items-center gap-2 whitespace-nowrap'
            : 'px-3.5 py-2.5 rounded-md bg-emerald-600/20 border border-emerald-500/40 hover:bg-emerald-600/30 text-xs font-semibold text-emerald-300 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0'
        }
      >
        {variant === 'card' ? <Smartphone className="w-4 h-4" /> : <Download className="w-3.5 h-3.5" />}
        Instalar App Web
      </button>

      {showGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
          <div className="w-full max-w-md bg-[#0F131A] border border-slate-800 rounded-xl shadow-2xl p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-amber-400">
                <Smartphone className="w-5 h-5" />
                <h3 className="text-sm font-bold text-slate-100">
                  Instalar TUG777 como App Web (Google / PWA)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="p-1 text-slate-400 hover:text-white rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isIOS ? (
              <div className="space-y-2 text-xs text-slate-300 leading-relaxed">
                <p>En iPhone / iPad (Safari):</p>
                <ol className="list-decimal list-inside space-y-1 text-slate-300">
                  <li>
                    Toca el botón <strong className="text-amber-300">Compartir</strong> en la barra inferior de Safari.
                  </li>
                  <li>
                    Desplázate y selecciona <strong className="text-amber-300">Agregar a pantalla de inicio</strong>.
                  </li>
                </ol>
              </div>
            ) : (
              <div className="space-y-2 text-xs text-slate-300 leading-relaxed">
                <p>En Google Chrome (Android o PC):</p>
                <ol className="list-decimal list-inside space-y-1 text-slate-300">
                  <li>
                    Abre el menú de Google Chrome (<strong className="text-amber-300">⋮</strong> arriba a la derecha) o el icono de instalar en la barra de direcciones.
                  </li>
                  <li>
                    Toca <strong className="text-amber-300">Instalar aplicación</strong> o <strong className="text-amber-300">Agregar a pantalla principal</strong>.
                  </li>
                </ol>
                <p className="text-[11px] text-slate-400 pt-1">
                  Se abrirá como aplicación independiente en pantalla completa conectada directo a tu dominio en Google Cloud con todas sus funciones.
                </p>
              </div>
            )}

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold"
              >
                Entendido
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
