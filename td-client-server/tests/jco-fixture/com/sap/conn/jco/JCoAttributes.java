package com.sap.conn.jco;
public class JCoAttributes {
 public String getSystemID(){return System.getenv().getOrDefault("TD_TEST_SID","DEV");}public String getClient(){return "100";}
}
