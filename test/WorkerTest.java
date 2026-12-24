package terrain.adapter;

import terrain.api.TerrainPreview;

import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.util.Map;
import java.util.zip.GZIPInputStream;

public class WorkerTest {
    static class Engine implements TerrainPreview {
        int opened, closed;

        @Override
        public Session open(long seed, String preset) {
            opened++;
            return new Session() {
                public void close() {
                    closed++;
                }

                public Tile sample(Request r) {
                    return new Tile(
                            62,
                            512,
                            false,
                            "{}",
                            Map.of("elevation", new float[r.size() * r.size()]),
                            Map.of(),
                            Map.of());
                }
            };
        }
    }

    public static void main(String[] args) throws Exception {
        Engine engine = new Engine();
        var request = new TerrainPreview.Request(-10, 12, 16, 80);
        try (Worker w = new Worker(engine)) {
            var bytes = w.capture(Long.MAX_VALUE, "default", request, "test");
            try (var in =
                    new DataInputStream(new GZIPInputStream(new ByteArrayInputStream(bytes)))) {
                if (in.readInt() != 0x54505631
                        || in.readLong() != Long.MAX_VALUE
                        || in.readInt() != -10)
                    throw new AssertionError("Unexpected snapshot header");
            }
            w.capture(Long.MAX_VALUE, "default", new TerrainPreview.Request(15, 0, 16, 8), "test");
            if (engine.opened != 1)
                throw new AssertionError("Same preset should reuse the session");
            w.capture(43L, "default", request, "test");
            w.capture(43L, "single", request, "test");
            if (engine.opened != 3 || engine.closed != 2)
                throw new AssertionError("Session mismatch");
        }
        if (engine.closed != 3) throw new AssertionError("Leaked session");
    }
}
