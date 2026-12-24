package terrain.api;

import java.util.List;
import java.util.Map;

/** Only JDK types cross this boundary. Providers own registry setup and worker lifetime. */
public interface TerrainPreview {
    Session open(long seed, String preset);

    interface Session extends AutoCloseable {
        Tile sample(Request request);

        @Override
        void close();
    }

    record Request(int x, int z, int size, int spacing) {
        public Request {
            if (size < 16
                    || size > 512
                    || (size & 1) != 0
                    || spacing < 1
                    || spacing > 256
                    || Math.abs((long) x) > 29_900_000
                    || Math.abs((long) z) > 29_900_000)
                throw new IllegalArgumentException("Grid out of bounds");
        }
    }

    /**
     * Grids are north first, X increases fastest. elevation and water are in blocks. Categorical
     * fields index their corresponding dictionaries. Colors use low byte red.
     */
    record Tile(
            float sea,
            float ceiling,
            boolean rivers,
            String presetJson,
            Map<String, float[]> fields,
            Map<String, int[]> colors,
            Map<String, List<String>> dictionaries) {}
}
