package com.sap.conn.jco;
public class JCoDestinationManager {
 public static JCoDestination getDestination(String name){if(com.sap.conn.jco.ext.Environment.provider.getDestinationProperties(name)==null)throw new IllegalArgumentException();return new JCoDestination();}
}
