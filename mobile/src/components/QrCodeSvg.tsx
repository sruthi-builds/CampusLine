import React, { useMemo } from 'react';
import { View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';
import QRCode from 'qrcode';

interface QrCodeSvgProps {
  value: string;
  size?: number;
  color?: string;
  bgColor?: string;
}

/**
 * Renders a 100% genuine scannable QR code using pure SVG rectangles
 * so fixed signed CampusLine tickets work offline on iOS, Android, and Web.
 */
export const QrCodeSvg: React.FC<QrCodeSvgProps> = ({
  value,
  size = 180,
  color = '#0F172A',
  bgColor = '#FFFFFF',
}) => {
  const matrix = useMemo(() => {
    try {
      const qr = QRCode.create(value || 'CAMPUSLINE', { errorCorrectionLevel: 'M' });
      const dim = qr.modules.size;
      const cells: { x: number; y: number }[] = [];
      for (let r = 0; r < dim; r++) {
        for (let c = 0; c < dim; c++) {
          if (qr.modules.get(r, c)) {
            cells.push({ x: c, y: r });
          }
        }
      }
      return { dim, cells };
    } catch {
      return { dim: 1, cells: [] };
    }
  }, [value]);

  const quiet = 2;
  const totalDim = matrix.dim + quiet * 2;
  const cellSize = size / totalDim;

  return (
    <View style={{ width: size, height: size, backgroundColor: bgColor, borderRadius: 12, overflow: 'hidden' }}>
      <Svg width={size} height={size} viewBox={`0 0 ${totalDim} ${totalDim}`}>
        <Rect x={0} y={0} width={totalDim} height={totalDim} fill={bgColor} />
        {matrix.cells.map((cell, i) => (
          <Rect key={i} x={cell.x + quiet} y={cell.y + quiet} width={1.02} height={1.02} fill={color} />
        ))}
      </Svg>
    </View>
  );
};
