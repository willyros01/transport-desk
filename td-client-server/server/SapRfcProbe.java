import java.lang.reflect.*;
import java.util.*;

/** Actual SAP RFC diagnostic. Requires the licensed SAP JCo runtime supplied by the customer.
 * PING performs a real SAP ping. Other operations use standard SAP function metadata through SAP JCo. No simulator fallback is permitted.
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
  static final Map<String,String> STANDARD = Map.of(
    "LANDSCAPE","TMS_CFG_READ_CONFIGURATION",
    "QUEUE","TMS_MGR_READ_TRANSPORT_QUEUE",
    "IMPORT","TMS_MGR_IMPORT_TR_REQUEST",
    "STATUS","TMS_MGR_READ_TP_LOGTAB",
    "LOG","TR_READ_GLOBAL_INFO_OF_REQUEST",
    "RELEASE","TRINT_RELEASE_REQUEST",
    "ADD_QUEUE","TMS_MGR_MAINTAIN_TR_QUEUE",
    "CATALOG","RFC_READ_TABLE",
    "DETAIL","RFC_READ_TABLE");
  static Object function(Object repository,String name)throws Exception {
    Object f=call(repository,"com.sap.conn.jco.JCoRepository","getFunction",new Class<?>[]{String.class},name);
    if(f==null)throw new IllegalStateException("STANDARD_RFC_UNAVAILABLE");
    return f;
  }
  static void set(Object record,String key,String value)throws Exception {
    call(record,"com.sap.conn.jco.JCoRecord","setValue",new Class<?>[]{String.class,String.class},key,value);
  }
  static String rows(Object function,String name)throws Exception {
    Object list=call(function,"com.sap.conn.jco.JCoFunction","getTableParameterList",new Class<?>[]{});
    Object table=call(list,"com.sap.conn.jco.JCoRecord","getTable",new Class<?>[]{String.class},name);
    int n=(int)call(table,"com.sap.conn.jco.JCoTable","getNumRows",new Class<?>[]{});
    int fields=(int)call(table,"com.sap.conn.jco.JCoRecord","getFieldCount",new Class<?>[]{});
    if(n>10000)throw new IllegalStateException("RESPONSE_LIMIT");
    StringJoiner output=new StringJoiner(",","[","]");
    for(int i=0;i<n;i++){
      call(table,"com.sap.conn.jco.JCoTable","setRow",new Class<?>[]{int.class},i);
      StringJoiner row=new StringJoiner(",","{","}");
      for(int j=0;j<fields;j++){
        String key=(String)call(table,"com.sap.conn.jco.JCoRecord","getFieldName",new Class<?>[]{int.class},j);
        String value=(String)call(table,"com.sap.conn.jco.JCoRecord","getString",new Class<?>[]{int.class},j);
        row.add(quote(key)+":"+quote(value));
      }
      output.add(row.toString());
    }
    return output.toString();
  }
  public static void main(String[] args) {
    try {
      Class<?> providerType = Class.forName("com.sap.conn.jco.ext.DestinationDataProvider");
      Properties p = new Properties();
      Map<String,String> names = Map.of("ashost", "TD_RFC_HOST", "sysnr", "TD_RFC_SYSNR", "client", "TD_RFC_CLIENT", "user", "TD_RFC_USER", "passwd", "TD_RFC_PASSWORD");
      boolean registered="registered".equals(System.getenv("TD_RFC_CONNECTION_TYPE"));
      if(registered){p.setProperty("jco.client.gwhost",System.getenv("TD_RFC_HOST"));p.setProperty("jco.client.gwserv",System.getenv("TD_RFC_GATEWAY_SERVICE"));p.setProperty("jco.client.tpname",System.getenv("TD_RFC_PROGRAM_ID"));p.setProperty("jco.client.type","E");}
      else for (var e : names.entrySet()) {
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
      if(!registered)call(destination, "com.sap.conn.jco.JCoDestination", "ping", new Class<?>[]{});
      Object attributes = registered?null:call(destination, "com.sap.conn.jco.JCoDestination", "getAttributes", new Class<?>[]{});
      String sid = registered?"":String.valueOf(call(attributes, "com.sap.conn.jco.JCoAttributes", "getSystemID", new Class<?>[]{}));
      String client = registered?"":String.valueOf(call(attributes, "com.sap.conn.jco.JCoAttributes", "getClient", new Class<?>[]{}));
      String operation = System.getenv().getOrDefault("TD_RFC_OPERATION", "PING");
      if (operation.equals("PING")&&!registered) {
        System.out.println("TD_RFC_V1 " + "{\"protocol\":\"sap-rfc\",\"sid\":" + quote(sid) + ",\"client\":" + quote(client) + ",\"pingVerified\":true}");
      } else {
        if(registered)throw new IllegalStateException("STANDARD_RFC_REGISTERED_PROFILE_UNVERIFIED");
        Object repository=call(destination,"com.sap.conn.jco.JCoDestination","getRepository",new Class<?>[]{});
        if(operation.equals("CAPABILITIES")){
          for(String name:new TreeSet<>(STANDARD.values()))function(repository,name);
          // Metadata visibility alone is not authorization or operational validation.
          throw new IllegalStateException("STANDARD_RFC_COMMISSIONING_NOT_VALIDATED");
        }
        String name=STANDARD.get(operation);
        if(name==null)throw new IllegalArgumentException("INVALID_OPERATION");
        Object f=function(repository,name);
        String table;
        if(operation.equals("LANDSCAPE")){table="TT_SYS";}
        else if(operation.equals("QUEUE")){
          Object inputs=call(f,"com.sap.conn.jco.JCoFunction","getImportParameterList",new Class<?>[]{});
          String target=System.getenv("TD_RFC_TARGET");
          set(inputs,"IV_SYSTEM",target.substring(0,3));
          set(inputs,"IV_COLLECT_DATA","X");
          table="TT_BUFFER";
        }else throw new IllegalStateException("STANDARD_RFC_OPERATION_NOT_VALIDATED");
        call(f,"com.sap.conn.jco.JCoFunction","execute",new Class<?>[]{Class.forName("com.sap.conn.jco.JCoDestination")},destination);
        String payload=rows(f,table);
        System.out.println("TD_RFC_V1 "+ "{\"protocol\":\"sap-rfc\",\"sid\":"+quote(sid)+",\"client\":"+quote(client)+",\"operation\":"+quote(operation)+",\"standardFunction\":"+quote(name)+",\"rows\":"+payload+"}");

      }
    } catch (Throwable failure) {
      while (failure instanceof InvocationTargetException && failure.getCause() != null) failure = failure.getCause();
      String category = failure instanceof ClassNotFoundException ? "SAP_JCO_NOT_INSTALLED" :
          failure instanceof IllegalStateException && failure.getMessage()!=null && failure.getMessage().startsWith("STANDARD_RFC_") ? failure.getMessage() :
          failure instanceof UnsatisfiedLinkError || failure instanceof ExceptionInInitializerError ? "SAP_NATIVE_RUNTIME_FAILURE" : "SAP_RFC_DIAGNOSTIC_FAILED";
      // Do not print connector settings, passwords or arbitrary remote exception messages.
      System.err.println("RFC_ERROR " + category);
      System.exit(2);
    }
  }
}
