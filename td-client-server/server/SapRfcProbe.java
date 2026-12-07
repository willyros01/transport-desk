import java.lang.reflect.*;
import java.util.*;

/** Actual SAP RFC diagnostic. Requires the licensed SAP JCo runtime supplied by the customer.
 * PING performs a real SAP ping. Other operations execute the installed Z_TD_API gateway through SAP JCo. No simulator fallback is permitted.
 */
public class SapRfcProbe {
  static Object call(Object object, String api, String name, Class<?>[] types, Object... args) throws Exception {
    return Class.forName(api).getMethod(name, types).invoke(object, args);
  }
  static String quote(String value) {
    StringBuilder b = new StringBuilder("\"");
    for (char c : value.toCharArray()) {
      if (c == '"' || c == '\\') b.append('\\').append(c);
      else if (c < 32) b.append(String.format("\\u%04x", (int)c));
      else b.append(c);
    }
    return b.append('"').toString();
  }
  public static void main(String[] args) {
    try {
      Class<?> providerType = Class.forName("com.sap.conn.jco.ext.DestinationDataProvider");
      Properties p = new Properties();
      Map<String,String> names = Map.of("ashost", "TD_RFC_HOST", "sysnr", "TD_RFC_SYSNR", "client", "TD_RFC_CLIENT", "user", "TD_RFC_USER", "passwd", "TD_RFC_PASSWORD");
      for (var e : names.entrySet()) {
        String value = System.getenv(e.getValue());
        if (value == null || value.isBlank()) throw new IllegalArgumentException("MISSING_CONFIGURATION");
        p.setProperty("jco.client." + e.getKey(), value);
      }
      p.setProperty("jco.client.lang", "EN");
      p.setProperty("jco.client.connect_timeout", "10000");
      // SNC must be explicitly provisioned; no browser TLS setting is reused for SAP RFC.
      for (String key : new String[]{"snc_mode", "snc_partnername", "snc_myname", "snc_qop", "snc_lib"}) {
        String value = System.getenv("TD_RFC_" + key.toUpperCase(Locale.ROOT));
        if (value != null && !value.isBlank()) p.setProperty("jco.client." + key, value);
      }
      Object provider = Proxy.newProxyInstance(providerType.getClassLoader(), new Class<?>[]{providerType}, (proxy, method, values) -> {
        switch (method.getName()) {
          case "getDestinationProperties": return "TD_REAL_PROBE".equals(values[0]) ? p : null;
          case "supportsEvents": return false;
          case "setDestinationDataEventListener": return null;
          case "toString": return "TD RFC diagnostic provider";
          case "hashCode": return System.identityHashCode(proxy);
          case "equals": return proxy == values[0];
          default: throw new UnsupportedOperationException();
        }
      });
      Class.forName("com.sap.conn.jco.ext.Environment").getMethod("registerDestinationDataProvider", providerType).invoke(null, provider);
      Object destination = Class.forName("com.sap.conn.jco.JCoDestinationManager").getMethod("getDestination", String.class).invoke(null, "TD_REAL_PROBE");
      call(destination, "com.sap.conn.jco.JCoDestination", "ping", new Class<?>[]{});
      Object attributes = call(destination, "com.sap.conn.jco.JCoDestination", "getAttributes", new Class<?>[]{});
      String sid = String.valueOf(call(attributes, "com.sap.conn.jco.JCoAttributes", "getSystemID", new Class<?>[]{}));
      String client = String.valueOf(call(attributes, "com.sap.conn.jco.JCoAttributes", "getClient", new Class<?>[]{}));
      String operation = System.getenv().getOrDefault("TD_RFC_OPERATION", "PING");
      if (operation.equals("PING")) {
        System.out.println("TD_RFC_V1 " + "{\"protocol\":\"sap-rfc\",\"sid\":" + quote(sid) + ",\"client\":" + quote(client) + ",\"pingVerified\":true}");
      } else {
        Set<String> operations = Set.of("CAPABILITIES", "DETAIL", "LANDSCAPE", "CATALOG", "QUEUE", "IMPORT", "STATUS", "LOG", "RELEASE", "ADD_QUEUE");
        if (!operations.contains(operation)) throw new IllegalArgumentException("INVALID_OPERATION");
        Object repository = call(destination, "com.sap.conn.jco.JCoDestination", "getRepository", new Class<?>[]{});
        Object function = call(repository, "com.sap.conn.jco.JCoRepository", "getFunction", new Class<?>[]{String.class}, "Z_TD_API");
        if (function == null) throw new IllegalStateException("SAP_GATEWAY_NOT_INSTALLED");
        Object inputs = call(function, "com.sap.conn.jco.JCoFunction", "getImportParameterList", new Class<?>[]{});
        Map<String,String> parameters = new LinkedHashMap<>();
        parameters.put("IV_OPERATION", operation);
        parameters.put("IV_REQUEST", System.getenv().getOrDefault("TD_RFC_REQUEST", ""));
        parameters.put("IV_TARGET", System.getenv().getOrDefault("TD_RFC_TARGET", ""));
        parameters.put("IV_OPERATION_ID", System.getenv().getOrDefault("TD_RFC_OPERATION_ID", ""));
        parameters.put("IV_FORCE", System.getenv().getOrDefault("TD_RFC_FORCE", ""));
        parameters.put("IV_REASON", System.getenv().getOrDefault("TD_RFC_REASON", ""));
        parameters.put("IV_ACTOR", System.getenv().getOrDefault("TD_RFC_ACTOR", ""));
        for (var parameter : parameters.entrySet()) call(inputs, "com.sap.conn.jco.JCoRecord", "setValue", new Class<?>[]{String.class, String.class}, parameter.getKey(), parameter.getValue());
        call(function, "com.sap.conn.jco.JCoFunction", "execute", new Class<?>[]{Class.forName("com.sap.conn.jco.JCoDestination")}, destination);
        Object outputs = call(function, "com.sap.conn.jco.JCoFunction", "getExportParameterList", new Class<?>[]{});
        String json = String.valueOf(call(outputs, "com.sap.conn.jco.JCoRecord", "getString", new Class<?>[]{String.class}, "EV_JSON"));
        if (json.length() > 2 * 1024 * 1024) throw new IllegalArgumentException("SAP_RESPONSE_TOO_LARGE");
        System.out.println("TD_RFC_V1 " + "{\"protocol\":\"sap-rfc\",\"sid\":" + quote(sid) + ",\"client\":" + quote(client) + ",\"operation\":" + quote(operation) + ",\"payload\":" + quote(json) + "}");
      }
    } catch (Throwable failure) {
      while (failure instanceof InvocationTargetException && failure.getCause() != null) failure = failure.getCause();
      String category = failure instanceof ClassNotFoundException ? "SAP_JCO_NOT_INSTALLED" :
          failure instanceof IllegalStateException && "SAP_GATEWAY_NOT_INSTALLED".equals(failure.getMessage()) ? "SAP_GATEWAY_NOT_INSTALLED" :
          failure instanceof UnsatisfiedLinkError || failure instanceof ExceptionInInitializerError ? "SAP_NATIVE_RUNTIME_FAILURE" : "SAP_RFC_DIAGNOSTIC_FAILED";
      // Do not print connector settings, passwords or arbitrary remote exception messages.
      System.err.println("RFC_ERROR " + category);
      System.exit(2);
    }
  }
}
